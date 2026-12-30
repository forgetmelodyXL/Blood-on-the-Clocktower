import { describe, expect, it } from 'vitest';
import type { GameEvent, GameTruth, Viewer } from '@botc/contracts';
import { act, dealtGame, lobbyWithPlayers, testScript } from '../helpers';
import {
  assertLogSafe,
  canReadLog,
  canReadLogChannel,
  countLogSince,
  decodeLogCursor,
  encodeLogCursor,
  isVisibleTo,
  logSourcePositions,
  projectLog,
  selectLogPage,
} from '../../src';
import type { LogQuery } from '@botc/contracts';

interface Scenario {
  state: GameTruth;
  events: GameEvent[];
}

const ALL: LogQuery = { kind: 'all', limit: 200 };

/** 白天一局：公聊 / 私聊 / 说书人私聊 / 公告 / 标记 / 提名投票，覆盖全部条目形态。 */
function scenario(whisperVisibility: 'public' | 'hidden' = 'public'): Scenario {
  let state = lobbyWithPlayers();
  const events: GameEvent[] = [];
  let clock = 1_000;

  const step = (actor: string, type: Parameters<typeof act>[2], payload: unknown = {}) => {
    clock += 100;
    const result = act(state, actor, type, payload, { now: clock });
    if (!result.ok) throw new Error(`${type} 失败: ${result.error.code}`);
    events.push(...result.events);
    state = result.state;
  };

  if (whisperVisibility === 'hidden') {
    step('st', 'game.settings.update', {
      settings: { ...state.settings, whisperVisibility: 'hidden' },
    });
  }
  step('st', 'game.deal');
  // 夜晚逐条结算夜序，直到进入白天。
  for (let guard = 0; state.phase !== 'day'; guard += 1) {
    if (guard > 20) throw new Error('推进到白天失败');
    step('st', 'phase.advance');
  }
  step('p1', 'chat.send', { channel: 'public', text: '我先说一句' });
  step('p1', 'whisper.invite', { seat: 2 });
  step('p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
  step('p1', 'chat.send', { channel: 'dm:1:2', text: '私下说' });
  step('p3', 'chat.send', { channel: 'dm:st:3', text: '问说书人' });
  step('st', 'chat.send', { channel: 'st-announce', text: '公告一句' });
  step('st', 'st.token.add', {
    seat: 1,
    token: { kind: 'poisoned', sourceSeat: 2, expiresAt: 'dawn' },
  });
  step('st', 'phase.advance'); // 白天 → 提名
  step('p1', 'nomination.make', { nominee: 3 });
  step('p1', 'vote.cast');
  step('p2', 'vote.cast');
  step('st', 'vote.resolve');
  return { state, events };
}

function logOf(state: GameTruth, events: GameEvent[], viewer: Viewer) {
  return projectLog(state, viewer, { events, chats: state.chats }, testScript);
}

describe('对局日志投影（§2.18 / D37 / D38）', () => {
  it('日志 DTO 键集合基线（新增字段即失败）', () => {
    const { state, events } = scenario();
    const entries = logOf(state, events, { kind: 'player', seat: 1 });
    const keys = [...new Set(entries.flatMap((entry) => Object.keys(entry)))].sort();
    expect(keys).toMatchSnapshot();
  });

  it('玩家只看公聊、自己的私聊、与自己有关的行动；他人的私聊与说书人标记不出现', () => {
    const { state, events } = scenario();
    const player = logOf(state, events, { kind: 'player', seat: 3 });
    const channels = new Set(player.map((entry) => entry.channel));

    expect(player.some((entry) => entry.channel === 'public')).toBe(true);
    expect(channels.has('dm:1:2')).toBe(false);
    expect(channels.has('dm:st:3')).toBe(true);
    expect(channels.has('st-announce')).toBe(true);
    // 玩家侧的行动类只有"自己的牌"与"你被唤醒"（D46），看不到任何他人的行动。
    const actions = player.filter((entry) => entry.kind === 'action');
    expect(actions.some((entry) => entry.text.startsWith('你拿到了一张牌'))).toBe(true);
    expect(
      actions.every(
        (entry) => entry.text.startsWith('你拿到了一张牌') || entry.text === '你被唤醒',
      ),
    ).toBe(true);

    // 同一局：说书人能看到全部私聊、标记与身份类条目。
    const st = logOf(state, events, { kind: 'st' });
    expect(st.some((entry) => entry.channel === 'dm:1:2')).toBe(true);
    expect(st.some((entry) => entry.kind === 'action')).toBe(true);
    expect(st.length).toBeGreaterThan(player.length);
  });

  it('玩家侧任意层级不得出现 trueRole / tokens / grimoire / poisonedBy / nightQueue', () => {
    const { state, events } = scenario();
    for (const seat of [1, 2, 3, 5]) {
      const entries = logOf(state, events, { kind: 'player', seat });
      const json = JSON.stringify(entries);
      for (const key of ['trueRole', 'tokens', 'grimoire', 'poisonedBy', 'nightQueue', 'payload']) {
        expect(json).not.toContain(`"${key}"`);
      }
      expect(json).not.toContain('poisoned');
      expect(() => assertLogSafe(entries, { kind: 'player', seat })).not.toThrow();
    }
  });

  it('「与你有关」：自己发出的公聊、自己参与的私聊、指向自己的事件', () => {
    const { state, events } = scenario();
    const mine = logOf(state, events, { kind: 'player', seat: 1 }).filter((entry) => entry.mine);
    expect(
      mine.some(
        (entry) => entry.kind === 'chat' && entry.channel === 'public' && entry.actorSeat === 1,
      ),
    ).toBe(true);
    expect(mine.some((entry) => entry.channel === 'dm:1:2')).toBe(true);
    expect(mine.some((entry) => entry.refs?.seat === 3)).toBe(true); // 自己提名了 3 号
    expect(mine.every((entry) => entry.mine)).toBe(true);

    const other = logOf(state, events, { kind: 'player', seat: 4 }).filter((entry) => entry.mine);
    expect(other.some((entry) => entry.channel === 'dm:1:2')).toBe(false);
  });

  it('hidden 私聊设置下第三方看不到关系事件，参与者仍可见', () => {
    const { state, events } = scenario('hidden');
    const opened = (viewer: Viewer) =>
      logOf(state, events, viewer).filter((entry) => entry.text.includes('开始私聊'));

    expect(opened({ kind: 'player', seat: 5 })).toHaveLength(0);
    expect(opened({ kind: 'player', seat: 1 })).toHaveLength(1);
    expect(opened({ kind: 'player', seat: 2 })).toHaveLength(1);
    expect(opened({ kind: 'st' })).toHaveLength(1);
    expect(opened({ kind: 'spectator' })).toHaveLength(0);

    // 私聊内容本身照旧只给双方。
    const third = logOf(state, events, { kind: 'player', seat: 5 });
    expect(third.some((entry) => entry.channel === 'dm:1:2')).toBe(false);
  });

  it('public 私聊设置下第三方可见关系事件但看不到内容', () => {
    const { state, events } = scenario('public');
    const third = logOf(state, events, { kind: 'player', seat: 5 });
    expect(third.some((entry) => entry.text.includes('开始私聊'))).toBe(true);
    expect(third.some((entry) => entry.channel === 'dm:1:2')).toBe(false);
  });

  it('旁观者只见公共条目（含公聊），不含任何私聊', () => {
    const { state, events } = scenario();
    const spectator = logOf(state, events, { kind: 'spectator' });
    expect(spectator.some((entry) => entry.kind === 'chat')).toBe(true);
    expect(spectator.every((entry) => !entry.channel?.startsWith('dm:'))).toBe(true);
    expect(spectator.some((entry) => entry.kind === 'action')).toBe(false);
  });

  it('角色与标记：玩家只看到"自己的牌"，说书人看到真值与标记文本', () => {
    const { state, events } = scenario();
    const seat1 = state.seats[0]!;
    const own = logOf(state, events, { kind: 'player', seat: 1 }).filter((entry) =>
      entry.text.startsWith('你拿到了一张牌'),
    );
    expect(own).toHaveLength(1);
    expect(own[0]!.text).toContain(
      testScript.roles.find((r) => r.id === seat1.shownRoleId)!.nameZh,
    );

    const stLog = logOf(state, events, { kind: 'st' });
    expect(stLog.some((entry) => entry.text.includes('（真）'))).toBe(true);
    expect(stLog.some((entry) => entry.text.includes('获得「'))).toBe(true);
    expect(stLog.some((entry) => entry.text.includes('夜间行动顺序已排定'))).toBe(true);
  });

  it('按天/阶段分组所需的 day 与 phase 由事件流推导', () => {
    const { state, events } = scenario();
    const st = logOf(state, events, { kind: 'st' });
    expect(st.some((entry) => entry.day === 1 && entry.phase === 'night')).toBe(true);
    expect(st.some((entry) => entry.day === 1 && entry.phase === 'day')).toBe(true);
    expect(st.every((entry) => entry.day >= 0)).toBe(true);
  });

  it('keyset 翻页不重复不遗漏，游标可编解码', () => {
    const { state, events } = scenario();
    const st = logOf(state, events, { kind: 'st' });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 50; guard += 1) {
      const page = selectLogPage(st, { kind: 'all', limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...page.entries.map((entry) => entry.id));
      if (!page.nextCursor) break;
      const decoded = decodeLogCursor(page.nextCursor);
      expect(decoded).not.toBeNull();
      expect(encodeLogCursor({ ts: decoded!.ts, id: decoded!.id })).toBe(page.nextCursor);
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(st.length);
  });

  it('筛选：kind=chat / system / mine、day、channel', () => {
    const { state, events } = scenario();
    const st = logOf(state, events, { kind: 'st' });
    const chats = selectLogPage(st, { kind: 'chat', limit: 200 }).entries;
    expect(chats.every((entry) => entry.kind === 'chat')).toBe(true);

    const systems = selectLogPage(st, { kind: 'system', limit: 200 }).entries;
    expect(systems.some((entry) => entry.kind === 'system')).toBe(true);
    expect(systems.every((entry) => entry.kind !== 'chat')).toBe(true);

    const dm = selectLogPage(st, { kind: 'all', channel: 'dm:1:2', limit: 200 }).entries;
    expect(dm).toHaveLength(1);
    expect(dm.every((entry) => entry.channel === 'dm:1:2')).toBe(true);

    const day1 = selectLogPage(st, { kind: 'all', day: 1, limit: 200 }).entries;
    expect(day1.every((entry) => entry.day === 1)).toBe(true);

    const mine = selectLogPage(logOf(state, events, { kind: 'player', seat: 1 }), {
      kind: 'mine',
      limit: 200,
    }).entries;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((entry) => entry.mine)).toBe(true);
  });

  it('新记录计数只数游标之后的可见条目', () => {
    const { state, events } = scenario();
    const st = logOf(state, events, { kind: 'st' });
    const latest = st[0]!;
    expect(countLogSince(st, ALL, encodeLogCursor(latest))).toBe(0);
    const older = st[Math.min(3, st.length - 1)]!;
    expect(countLogSince(st, ALL, encodeLogCursor(older))).toBe(3);
    expect(countLogSince(st, ALL, 'not-a-cursor')).toBe(0);
  });

  it('频道可读性：说书人全量、玩家只认自己参与的私聊、旁观者只认旁观频道', () => {
    const { state } = scenario('hidden');
    expect(canReadLogChannel(state, { kind: 'st' }, 'dm:4:5')).toBe(true);
    expect(canReadLogChannel(state, { kind: 'player', seat: 4 }, 'dm:4:5')).toBe(true);
    expect(canReadLogChannel(state, { kind: 'player', seat: 1 }, 'dm:4:5')).toBe(false);
    expect(canReadLogChannel(state, { kind: 'player', seat: 1 }, 'public')).toBe(true);
    expect(canReadLogChannel(state, { kind: 'player', seat: 1 }, 'st-announce')).toBe(true);
    expect(canReadLogChannel(state, { kind: 'spectator' }, 'spectator')).toBe(true);
    expect(canReadLogChannel(state, { kind: 'spectator' }, 'dm:1:2')).toBe(false);
  });

  it('玩家不因死亡失去历史可见性（alive 不参与通讯判定）', () => {
    let state = dealtGame();
    state = structuredClone(state);
    state.seats[0]!.alive = false;
    const chat = {
      id: 'm-dead',
      channel: 'public',
      senderSeat: 1,
      text: '死者也能回看',
      at: 9_000,
    };
    const entries = projectLog(
      state,
      { kind: 'player', seat: 1 },
      { events: [], chats: [chat] },
      testScript,
    );
    expect(entries.some((entry) => entry.id === 'msg:m-dead')).toBe(true);

    // 发牌清空公聊只影响展示：等待厅发言不进日志。
    const lobbyChat = { ...chat, id: 'm-lobby', at: (state.publicChatClearedAt ?? 0) - 1 };
    const afterClear = projectLog(
      state,
      { kind: 'player', seat: 1 },
      { events: [], chats: [lobbyChat] },
      testScript,
    );
    expect(afterClear).toHaveLength(0);
  });

  it('isVisibleTo：hidden 关系事件只给双方，RoleAssigned 只给本人', () => {
    const { state, events } = scenario('hidden');
    const opened = events.find((event) => event.type === 'WhisperOpened');
    if (!opened) throw new Error('缺少 WhisperOpened');
    expect(isVisibleTo(opened, { kind: 'player', seat: 1 }, state.settings)).toBe(true);
    expect(isVisibleTo(opened, { kind: 'player', seat: 5 }, state.settings)).toBe(false);
    expect(isVisibleTo(opened, { kind: 'st' }, state.settings)).toBe(true);

    const assigned = events.find((event) => event.type === 'RoleAssigned');
    if (!assigned) throw new Error('缺少 RoleAssigned');
    const owner = assigned.payload.seat;
    const other = owner === 5 ? 4 : 5;
    expect(isVisibleTo(assigned, { kind: 'player', seat: owner }, state.settings)).toBe(true);
    expect(isVisibleTo(assigned, { kind: 'player', seat: other }, state.settings)).toBe(false);
    expect(isVisibleTo(assigned, { kind: 'spectator' }, state.settings)).toBe(false);
  });

  it('D42 权限：旁观只读已结束的对局，进行中一律拒绝', () => {
    const { state } = scenario();
    expect(canReadLog(state, { kind: 'spectator' })).toBe(false);
    expect(canReadLog({ ...state, phase: 'ended' }, { kind: 'spectator' })).toBe(true);
    expect(canReadLog(state, { kind: 'player', seat: 1 })).toBe(true);
    expect(canReadLog(state, { kind: 'st' })).toBe(true);
  });

  it('筛选补 action：system = 系统 + 行动，action 为独占筛选（D41-6）', () => {
    const { state, events } = scenario();
    const st = logOf(state, events, { kind: 'st' });
    const action = selectLogPage(st, { kind: 'action', limit: 200 }).entries;
    expect(action.length).toBeGreaterThan(0);
    expect(action.every((entry) => entry.kind === 'action')).toBe(true);

    const system = selectLogPage(st, { kind: 'system', limit: 200 }).entries;
    expect(system.some((entry) => entry.kind === 'system')).toBe(true);
    expect(system.some((entry) => entry.kind === 'action')).toBe(true);
    expect(system.every((entry) => entry.kind !== 'chat')).toBe(true);
  });

  it('游标翻译成两个源的各自位置（同毫秒 msg 在 evt 之前）', () => {
    expect(logSourcePositions(encodeLogCursor({ ts: 5, id: 'evt:7' }))).toEqual({
      events: { at: 5, seq: 7 },
      chats: { at: 5, id: '' },
    });
    expect(logSourcePositions(encodeLogCursor({ ts: 5, id: 'msg:m1' }))).toEqual({
      events: { at: 5, seq: 2_147_483_647 },
      chats: { at: 5, id: 'm1' },
    });
    expect(logSourcePositions('not-a-cursor')).toBeNull();
  });

  it('newCount 只算对该 viewer 可见的条目（说书人的私密操作不计入玩家）', () => {
    const { state, events } = scenario();
    const playerEntries = logOf(state, events, { kind: 'player', seat: 3 });
    const stEntries = logOf(state, events, { kind: 'st' });
    const pivot = playerEntries[Math.floor(playerEntries.length / 2)]!;
    const since = encodeLogCursor(pivot);
    const isNewer = (entry: { ts: number; id: string }) =>
      entry.ts > pivot.ts || (entry.ts === pivot.ts && entry.id > pivot.id);
    const expected = playerEntries.filter(isNewer).length;
    expect(countLogSince(playerEntries, ALL, since)).toBe(expected);
    // 同一段时间里还有 RoleAssigned / TokenAdded 等说书人专属条目，玩家不该被它们计数。
    expect(countLogSince(stEntries, ALL, since)).toBeGreaterThan(expected);
  });

  it('夜间信息按 NightInfoDelivered 派生给目标座位，说书人不重复生成（D44）', () => {
    let state = dealtGame();
    const events: GameEvent[] = [];
    const target = state.nightQueue.find((step) => step.seatIndex !== null);
    if (!target) throw new Error('测试剧本没有带座位的夜序步骤');

    for (let guard = 0; guard < 20 && state.phase === 'night'; guard += 1) {
      const pending = state.nightQueue.find((step) => step.status === 'pending');
      if (!pending) break;
      const note = pending.id === target.id ? '你看到 2 号或 4 号里有一个间谍' : undefined;
      const result = act(state, 'st', 'night.next', note ? { note } : {}, { now: 1_000 + guard });
      if (!result.ok) throw new Error(result.error.code);
      events.push(...result.events);
      state = result.state;
      if (pending.id === target.id) break;
    }

    const seat = target.seatIndex!;
    const other = seat === 1 ? 2 : 1;
    const own = logOf(state, events, { kind: 'player', seat }).filter((entry) =>
      entry.text.startsWith('你收到的夜间信息'),
    );
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ kind: 'action', mine: true });
    expect(own[0]!.text).toContain('间谍');

    expect(
      logOf(state, events, { kind: 'player', seat: other }).some((entry) =>
        entry.text.startsWith('你收到的夜间信息'),
      ),
    ).toBe(false);
    expect(
      logOf(state, events, { kind: 'st' }).some((entry) =>
        entry.text.startsWith('你收到的夜间信息'),
      ),
    ).toBe(false);
  });

  it('PlayerWoken：只给该座位「你被唤醒」，同夜有信息则不生成（D46）', () => {
    const run = (note?: string) => {
      let state = dealtGame();
      const events: GameEvent[] = [];
      const target = state.nightQueue.find((step) => step.seatIndex !== null);
      if (!target) throw new Error('测试剧本没有带座位的夜序步骤');
      for (let guard = 0; guard < 20 && state.phase === 'night'; guard += 1) {
        const pending = state.nightQueue.find((step) => step.status === 'pending');
        if (!pending) break;
        const payload = pending.id === target.id && note ? { note } : {};
        const result = act(state, 'st', 'night.next', payload, { now: 2_000 + guard });
        if (!result.ok) throw new Error(result.error.code);
        events.push(...result.events);
        state = result.state;
        if (pending.id === target.id) break;
      }
      return { state, events, seat: target.seatIndex! };
    };

    const plain = run();
    const own = logOf(plain.state, plain.events, { kind: 'player', seat: plain.seat }).filter(
      (entry) => entry.text === '你被唤醒',
    );
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ kind: 'action', mine: true });

    const other = plain.seat === 1 ? 2 : 1;
    expect(
      logOf(plain.state, plain.events, { kind: 'player', seat: other }).some(
        (entry) => entry.text === '你被唤醒',
      ),
    ).toBe(false);
    expect(
      logOf(plain.state, plain.events, { kind: 'st' }).some((entry) => entry.text === '你被唤醒'),
    ).toBe(false);

    // 同一步骤投递了信息：只留「你收到的夜间信息」，不再生成唤醒条目。
    const withInfo = run('你是占卜师');
    expect(
      logOf(withInfo.state, withInfo.events, { kind: 'player', seat: withInfo.seat }).some(
        (entry) => entry.text === '你被唤醒',
      ),
    ).toBe(false);
  });
});
