import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { tbScript } from '@botc/content';
import type { GameEvent } from '@botc/contracts';
import { GameStore, type SessionUser } from '../src/gameStore';
import { GameRepository } from '../src/db/games';
import { ScriptRepository } from '../src/db/scripts';
import { startTestDatabase, type TestDatabase } from './helpers/database';

const ST: SessionUser = { userId: 'st', nickname: 'ST' };

function player(index: number): SessionUser {
  return { userId: `p${index}`, nickname: `P${index}` };
}

function makeStore(
  pool: TestDatabase['pool'],
  onCommitted?: (gameId: string, events: GameEvent[]) => void,
  games?: GameRepository,
) {
  return new GameStore({
    games: games ?? new GameRepository(pool),
    scripts: new ScriptRepository(pool),
    onCommitted,
    logger: { error: () => undefined },
  });
}

async function createGame(store: GameStore, scriptId?: string) {
  const created = await store.create(ST, undefined, { scriptId });
  if (!created.ok) throw new Error(`建房失败: ${created.error.code}`);
  return created.state.id;
}

async function seatPlayers(store: GameStore, gameId: string, count = 5) {
  for (let seat = 1; seat <= count; seat += 1) {
    const outcome = await store.execute(gameId, player(seat), {
      id: `seat-${seat}`,
      type: 'seat.take',
      payload: { seat },
    });
    if (!outcome.ok) throw new Error(`就座失败: ${outcome.error.code}`);
  }
}

async function advanceToDay(store: GameStore, gameId: string) {
  const dealt = await store.execute(gameId, ST, { id: 'deal', type: 'game.deal', payload: {} });
  if (!dealt.ok) throw new Error(`发牌失败: ${dealt.error.code}`);
  let step = 0;
  while (store.get(gameId)?.phase !== 'day') {
    step += 1;
    const outcome = await store.execute(gameId, ST, {
      id: `advance-${step}`,
      type: 'phase.advance',
      payload: {},
    });
    if (!outcome.ok) throw new Error(`推进阶段失败: ${outcome.error.code}`);
    if (step > 20) throw new Error('阶段推进未收敛');
  }
}

class FailingGameRepository extends GameRepository {
  failNext = false;

  override async appendCommand(
    input: Parameters<GameRepository['appendCommand']>[0],
  ): ReturnType<GameRepository['appendCommand']> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('模拟事务失败');
    }
    return super.appendCommand(input);
  }
}

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestDatabase();
});

afterAll(async () => {
  await db?.stop();
});

describe('Postgres 持久化与恢复', () => {
  it('进程重启后按事件重放恢复局面，并可继续接收命令', async () => {
    const commits = vi.fn();
    const store = makeStore(db.pool, commits);
    await store.init();
    const gameId = await createGame(store);
    await seatPlayers(store, gameId);
    await advanceToDay(store, gameId);

    const chat = await store.execute(gameId, player(1), {
      id: 'chat-1',
      type: 'chat.send',
      payload: { channel: 'public', text: '重启前的消息' },
    });
    expect(chat.ok).toBe(true);

    const expected = store.get(gameId);
    expect(expected?.phase).toBe('day');
    expect(commits).toHaveBeenCalled();

    // 新实例 = 进程重启：内存全丢，只能靠 games + events 恢复。
    const restarted = makeStore(db.pool);
    await restarted.init();
    expect(restarted.get(gameId)).toEqual(expected);

    const after = await restarted.execute(gameId, player(1), {
      id: 'chat-2',
      type: 'chat.send',
      payload: { channel: 'public', text: '重启后的消息' },
    });
    expect(after.ok).toBe(true);
    if (after.ok) expect(after.seq).toBe((expected?.seq ?? 0) + 1);
  });

  it('发牌清空公聊：重启重放后历史接口仍不返回等待厅消息', async () => {
    const store = makeStore(db.pool);
    await store.init();
    const gameId = await createGame(store);
    await seatPlayers(store, gameId, 2);

    const lobbyChat = await store.execute(gameId, player(1), {
      id: 'lobby-chat',
      type: 'chat.send',
      payload: { channel: 'public', text: '大厅闲聊' },
    });
    expect(lobbyChat.ok).toBe(true);
    // 清空标记是毫秒时间戳：让等待厅消息明确落在标记之前。
    await new Promise((resolve) => setTimeout(resolve, 5));

    const dealt = await store.execute(gameId, ST, { id: 'deal', type: 'game.deal', payload: {} });
    expect(dealt.ok).toBe(true);

    // 新实例 = 进程重启：清空标记只能从 events 重放恢复。
    const restarted = makeStore(db.pool);
    await restarted.init();
    const history = await restarted.chatHistory(gameId, player(1), 'public', null, 30);
    expect(history.ok).toBe(true);
    if (history.ok) expect(history.messages).toEqual([]);

    const review = await restarted.review(gameId, ST, false);
    expect(review.ok).toBe(true);
    if (review.ok) {
      expect(review.review.chat.map((message) => message.text)).toContain('大厅闲聊');
    }
  });

  it('重复命令只落一次事件，重启后仍能按 command id 去重', async () => {
    const store = makeStore(db.pool);
    await store.init();
    const gameId = await createGame(store);
    await seatPlayers(store, gameId);
    await advanceToDay(store, gameId);

    const command = {
      id: 'same-chat-id',
      type: 'chat.send' as const,
      payload: { channel: 'public', text: '只应出现一次' },
    };
    const [first, second] = await Promise.all([
      store.execute(gameId, player(1), command),
      store.execute(gameId, player(1), command),
    ]);
    expect(first.ok && second.ok).toBe(true);
    expect((first.ok ? first.events.length : 0) + (second.ok ? second.events.length : 0)).toBe(1);

    const restarted = makeStore(db.pool);
    await restarted.init();
    const replay = await restarted.execute(gameId, player(1), command);
    expect(replay.ok).toBe(true);
    if (replay.ok) expect(replay.events).toHaveLength(0);

    const chats = await db.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chats WHERE game_id = $1 AND channel = 'public'",
      [gameId],
    );
    expect(chats.rows[0]?.count).toBe(1);
  });

  it('并发命令按单写者串行落库，事件 seq 连续且不重复', async () => {
    const store = makeStore(db.pool);
    await store.init();
    const gameId = await createGame(store);

    const outcomes = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        store.execute(gameId, player(i + 1), {
          id: `concurrent-seat-${i + 1}`,
          type: 'seat.take',
          payload: { seat: i + 1 },
        }),
      ),
    );
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(store.get(gameId)?.seats.filter((seat) => seat.userId !== null)).toHaveLength(5);

    const events = await db.pool.query<{ seq: number; type: string }>(
      'SELECT seq, type FROM events WHERE game_id = $1 ORDER BY seq',
      [gameId],
    );
    expect(events.rows.map((row) => Number(row.seq))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.rows.filter((row) => row.type === 'SeatTaken')).toHaveLength(5);
  });

  it('事务失败不更新内存、不广播，重试可成功', async () => {
    const games = new FailingGameRepository(db.pool);
    const commits = vi.fn();
    const store = makeStore(db.pool, commits, games);
    await store.init();
    const gameId = await createGame(store);
    await seatPlayers(store, gameId, 2);
    commits.mockClear();

    const before = store.get(gameId)!;
    const beforeEvents = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM events WHERE game_id = $1',
      [gameId],
    );
    games.failNext = true;

    const failed = await store.execute(gameId, player(3), {
      id: 'will-fail',
      type: 'seat.take',
      payload: { seat: 3 },
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('STORAGE_ERROR');
    expect(commits).not.toHaveBeenCalled();
    expect(store.get(gameId)).toEqual(before);
    expect(store.get(gameId)?.seats[2]?.userId).toBeNull();

    const afterEvents = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM events WHERE game_id = $1',
      [gameId],
    );
    expect(afterEvents.rows[0]?.count).toBe(beforeEvents.rows[0]?.count);

    const retry = await store.execute(gameId, player(3), {
      id: 'will-fail',
      type: 'seat.take',
      payload: { seat: 3 },
    });
    expect(retry.ok).toBe(true);
    expect(commits).toHaveBeenCalledTimes(1);
    expect(store.get(gameId)?.seats[2]?.userId).toBe('p3');
  });

  it('真实事务失败时命令、事件与座位快照一起回滚，且不广播', async () => {
    const commits = vi.fn();
    const store = makeStore(db.pool, commits);
    await store.init();
    const gameId = await createGame(store);
    await seatPlayers(store, gameId, 2);

    const before = store.get(gameId)!;
    // 抢占下一个 seq，让 appendCommand 的事件插入触发唯一键冲突。
    await db.pool.query(
      `INSERT INTO events (game_id, seq, type, payload, actor_user_id, visibility, at)
       VALUES ($1, $2, 'RoleAcked', '{}'::jsonb, 'st', 'st', $3)`,
      [gameId, before.seq + 1, Date.now()],
    );
    commits.mockClear();

    const failed = await store.execute(gameId, player(3), {
      id: 'real-tx-fail',
      type: 'seat.take',
      payload: { seat: 3 },
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('STORAGE_ERROR');
    expect(commits).not.toHaveBeenCalled();
    expect(store.get(gameId)).toEqual(before);

    const command = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM commands WHERE game_id = $1 AND command_id = $2',
      [gameId, 'real-tx-fail'],
    );
    expect(command.rows[0]?.count).toBe(0);
    const seat = await db.pool.query<{ user_id: string | null }>(
      'SELECT user_id FROM seats WHERE game_id = $1 AND idx = 3',
      [gameId],
    );
    expect(seat.rows[0]?.user_id).toBeNull();
  });

  it('剧本写库幂等并保留历史版本，建房锁定 version id', async () => {
    const scripts = new ScriptRepository(db.pool);
    const builtin = await scripts.latestVisible('tb', null);
    expect(builtin?.version).toBe(3);
    expect(builtin?.id).toBe('tb@3');

    const fixture = structuredClone(tbScript);
    fixture.id = 'fixture-script';
    fixture.name = '版本测试';
    fixture.version = 1;

    const v1 = await scripts.save(fixture, {
      source: 'builtin',
      visibility: 'shared',
      ownerUserId: null,
    });
    const again = await scripts.save(fixture, {
      source: 'builtin',
      visibility: 'shared',
      ownerUserId: null,
    });
    expect(v1.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.script.id).toBe(v1.script.id);

    const changed = structuredClone(fixture);
    changed.name = '版本测试 v2';
    changed.version = 2;
    const v2 = await scripts.save(changed, {
      source: 'builtin',
      visibility: 'shared',
      ownerUserId: null,
    });
    expect(v2.created).toBe(true);
    expect(v2.script.id).toBe('fixture-script@2');
    expect(await scripts.getVersion(v1.script.id)).not.toBeNull();
    expect((await scripts.latestVisible('fixture-script', null))?.version).toBe(2);

    const store = makeStore(db.pool);
    await store.init();
    const gameId = await createGame(store, 'fixture-script');
    const record = await new GameRepository(db.pool).findById(gameId);
    expect(record?.scriptVersionId).toBe(v2.script.id);
  });
});
