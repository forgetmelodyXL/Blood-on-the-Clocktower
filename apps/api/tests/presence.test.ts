import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GameRepository } from '../src/db/games';
import { ScriptRepository } from '../src/db/scripts';
import { GameStore, type SessionUser } from '../src/gameStore';
import { Presence } from '../src/presence';
import { startTestDatabase, type TestDatabase } from './helpers/database';

const ST: SessionUser = { userId: 'st', nickname: 'ST' };

function player(index: number): SessionUser {
  return { userId: `p${index}`, nickname: `P${index}` };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let db: TestDatabase;

beforeAll(async () => {
  db = await startTestDatabase(55441);
});

afterAll(async () => {
  await db?.stop();
});

describe('presence（在线状态）', () => {
  it('多连接合并去抖，只广播一次；断线后广播离线', async () => {
    const published: Array<[string, number, boolean]> = [];
    const presence = new Presence((gameId, seat, connected) => {
      published.push([gameId, seat, connected]);
    }, 10);

    presence.sync('g1', 1, 'socket-a');
    presence.sync('g1', 1, 'socket-b');
    expect(presence.isConnected('g1', 1)).toBe(true);
    await wait(30);
    expect(published).toEqual([['g1', 1, true]]);

    presence.leave('socket-a');
    await wait(30);
    expect(published).toHaveLength(1);
    expect(presence.isConnected('g1', 1)).toBe(true);

    presence.leave('socket-b');
    await wait(30);
    expect(published).toEqual([
      ['g1', 1, true],
      ['g1', 1, false],
    ]);
    presence.close();
  });

  it('座位变化先清旧座位，不留下幽灵在线', async () => {
    const presence = new Presence(() => undefined, 5);
    presence.sync('g1', 1, 's1');
    presence.sync('g1', 2, 's1');
    expect(presence.isConnected('g1', 1)).toBe(false);
    expect(presence.isConnected('g1', 2)).toBe(true);
    presence.sync('g1', null, 's1');
    expect(presence.isConnected('g1', 2)).toBe(false);
    presence.close();
  });

  it('快照 connected 走内存 presence，且不写事件、不推进 seq', async () => {
    const presence = new Presence(() => undefined, 5);
    const store = new GameStore({
      games: new GameRepository(db.pool),
      scripts: new ScriptRepository(db.pool),
      presence: { isConnected: (gameId, seat) => presence.isConnected(gameId, seat) },
      logger: { error: () => undefined },
    });
    await store.init();
    const created = await store.create(ST);
    if (!created.ok) throw new Error(created.error.code);
    const gameId = created.state.id;
    await store.execute(gameId, player(1), {
      id: 'presence-seat-1',
      type: 'seat.take',
      payload: { seat: 1 },
    });
    await store.execute(gameId, player(2), {
      id: 'presence-seat-2',
      type: 'seat.take',
      payload: { seat: 2 },
    });

    const before = store.get(gameId)!;
    const eventsBefore = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM events WHERE game_id = $1',
      [gameId],
    );

    presence.sync(gameId, 1, 'socket-1');
    const view = await store.view(gameId, 'p1');
    expect(view?.seats.find((seat) => seat.index === 1)?.connected).toBe(true);
    expect(view?.seats.find((seat) => seat.index === 2)?.connected).toBe(false);

    const after = store.get(gameId)!;
    const eventsAfter = await db.pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM events WHERE game_id = $1',
      [gameId],
    );
    expect(after.seq).toBe(before.seq);
    expect(eventsAfter.rows[0]?.count).toBe(eventsBefore.rows[0]?.count);

    presence.leave('socket-1');
    const offline = await store.view(gameId, 'p1');
    expect(offline?.seats.every((seat) => !seat.connected)).toBe(true);
    presence.close();
  });
});
