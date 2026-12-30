import { describe, expect, it } from 'vitest';
import {
  GameViewSchema,
  type GameTruth,
  type GameView,
  type StGameView,
  type StSeatView,
} from '@botc/contracts';
import { assertProjectionSafe, deriveComposition, project, scriptInfo } from '../../src';
import { act, dealtGame, lobbyWithPlayers, must, testScript, viewOf } from '../helpers';

function keyPaths(node: unknown, prefix = ''): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((item, index) => keyPaths(item, `${prefix}[${index}]`));
  }
  if (node && typeof node === 'object') {
    return Object.keys(node as Record<string, unknown>)
      .sort()
      .flatMap((key) => [
        prefix ? `${prefix}.${key}` : key,
        ...keyPaths((node as Record<string, unknown>)[key], `${prefix}.${key}`),
      ]);
  }
  return [prefix];
}

function toDay(state: GameTruth = dealtGame()): GameTruth {
  let current = state;
  let guard = 0;
  while (current.phase !== 'day') {
    current = must(current, 'st', 'phase.advance');
    guard += 1;
    if (guard > 30) throw new Error('阶段推进死循环');
  }
  return current;
}

function votingState(): GameTruth {
  let state = toDay();
  state = must(state, 'st', 'phase.advance');
  state = must(state, 'p1', 'nomination.make', { nominee: 3 });
  state = must(state, 'p1', 'vote.cast');
  return must(state, 'p2', 'vote.cast');
}

/** 白天 + 一段耳语 + ST 标记 + 一次已结算提名，覆盖公共字段的全部形态。 */
function publicScenario(): GameTruth {
  let state = toDay();
  state = must(state, 'st', 'phase.advance');
  state = must(state, 'p1', 'nomination.make', { nominee: 3 });
  state = must(state, 'p1', 'vote.cast');
  state = must(state, 'p2', 'vote.cast');
  state = must(state, 'st', 'vote.resolve');
  state = toDay(state);
  expect(state.day).toBe(2);

  state = must(state, 'p1', 'whisper.invite', { seat: 2 });
  state = must(state, 'p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
  state = must(state, 'st', 'st.token.add', {
    seat: 3,
    token: { kind: 'poisoned', sourceSeat: 1, expiresAt: 'dawn' },
  });
  return state;
}

function hiddenScenario(): GameTruth {
  let state = lobbyWithPlayers();
  state = must(state, 'st', 'game.settings.update', {
    settings: { ...state.settings, whisperVisibility: 'hidden' },
  });
  state = toDay(must(state, 'st', 'game.deal'));
  state = must(state, 'p1', 'whisper.invite', { seat: 2 });
  return must(state, 'p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
}

/** 说书人视野旁观（§2.5.2）：同一张牌面对旁观者开放身份字段，但仍是只读投影。 */
function stVisionScenario(): GameTruth {
  let state = lobbyWithPlayers();
  state = must(state, 'st', 'game.settings.update', {
    settings: { ...state.settings, spectatorVision: 'storyteller' },
  });
  state = toDay(must(state, 'st', 'game.deal'));
  return must(state, 'st', 'st.token.add', {
    seat: 3,
    token: { kind: 'poisoned', sourceSeat: 1, expiresAt: 'dawn' },
  });
}

describe('视图契约基线（§2.5.1）', () => {
  it('三类收件人的键集合基线（多余字段即失败）', () => {
    const state = publicScenario();
    const views: Record<string, string[]> = {
      st: keyPaths(viewOf(state, { kind: 'st' })),
      player1: keyPaths(viewOf(state, { kind: 'player', seat: 1 })),
      player3: keyPaths(viewOf(state, { kind: 'player', seat: 3 })),
      spectator: keyPaths(viewOf(state, { kind: 'spectator' })),
    };
    expect(views).toMatchSnapshot();
  });

  it('说书人视野旁观与 ST 同形，但 me.view 仍是 spectator（无权限）', () => {
    const state = stVisionScenario();
    const view = viewOf(state, { kind: 'spectator' });
    expect(view.me.view).toBe('spectator');
    expect(view.me.canAct).toEqual({ nominate: false, vote: false, whisper: false });
    expect(view.room.spectatorVision).toBe('storyteller');
    expect(view).toMatchSnapshot();
  });

  it('玩家与旁观视图不含任何 ST 专属键', () => {
    const state = publicScenario();
    for (const seat of [1, 3]) {
      const view = viewOf(state, { kind: 'player', seat });
      const json = JSON.stringify(view);
      for (const key of ['trueRole', 'trueRoleId', 'tokens', 'alignment', 'nightQueue']) {
        expect(json).not.toContain(`"${key}"`);
      }
      assertProjectionSafe(view);
    }
    const spectator = viewOf(state, { kind: 'spectator' });
    expect(JSON.stringify(spectator)).not.toContain('"trueRole"');
    assertProjectionSafe(spectator);
  });

  it('说书人视图含真实角色、所见角色与标记，玩家视图里这些键不存在', () => {
    const state = publicScenario();
    const st = viewOf(state, { kind: 'st' });
    if (st.me.view !== 'st') throw new Error('me.view 错误');
    const stSeats = st.seats as StSeatView[];
    expect(stSeats.every((seat) => seat.trueRole !== null)).toBe(true);
    expect(stSeats[2]!.tokens).toHaveLength(1);

    const player = viewOf(state, { kind: 'player', seat: 1 });
    for (const seat of player.seats) {
      expect('trueRole' in seat).toBe(false);
      expect('tokens' in seat).toBe(false);
      expect('alignment' in seat).toBe(false);
    }
  });

  it('夜序只下发给说书人：ST 视图带步骤，玩家视图无该键', () => {
    const state = publicScenario();
    const st = viewOf(state, { kind: 'st' }) as StGameView;
    expect(st.nightQueue.length).toBeGreaterThan(0);
    expect(st.nightQueue.every((step) => step.roleId.length > 0)).toBe(true);

    const player = viewOf(state, { kind: 'player', seat: 1 });
    expect(JSON.stringify(player)).not.toContain('"nightQueue"');
  });

  it('me.shownRole 只给本人，说书人未就座时为空', () => {
    const state = publicScenario();
    const view = viewOf(state, { kind: 'player', seat: 1 });
    expect(view.me.shownRole?.id).toBe(state.seats[0]!.shownRoleId);
    const other = viewOf(state, { kind: 'player', seat: 2 });
    expect(other.me.shownRole?.id).toBe(state.seats[1]!.shownRoleId);

    const st = viewOf(state, { kind: 'st' });
    expect(st.me.seat).toBeNull();
    expect(st.me.shownRole).toBeNull();
  });

  it('channels 只下发渲染子集：不含 voice，且按座位分别不同', () => {
    const state = publicScenario();
    const views = {
      st: viewOf(state, { kind: 'st' }),
      p1: viewOf(state, { kind: 'player', seat: 1 }),
      p3: viewOf(state, { kind: 'player', seat: 3 }),
      spectator: viewOf(state, { kind: 'spectator' }),
    };
    for (const view of Object.values(views)) {
      expect(JSON.stringify(view.channels)).not.toContain('voice');
      for (const channel of view.channels) {
        expect(Object.keys(channel).sort()).toEqual(
          expect.arrayContaining(['id', 'kind', 'label', 'canWrite']),
        );
      }
    }
    expect(views.p1.channels.map((item) => item.id)).not.toEqual(
      views.p3.channels.map((item) => item.id),
    );
    expect(views.p1.channels.some((item) => item.id === 'dm:1:2')).toBe(true);
    expect(views.p3.channels.some((item) => item.id === 'dm:1:2')).toBe(false);
    expect(views.st.channels.every((item) => item.id !== 'spectator')).toBe(true);
    expect(views.spectator.channels.map((item) => item.id)).toContain('spectator');
  });

  it('chatClearedAt：等待厅为 null，发牌后下发清空时间点（三类收件人一致）', () => {
    const lobby = lobbyWithPlayers();
    for (const viewer of [
      { kind: 'st' as const },
      { kind: 'player' as const, seat: 1 },
      { kind: 'spectator' as const },
    ]) {
      expect(viewOf(lobby, viewer).chatClearedAt).toBeNull();
    }
    const dealt = dealtGame();
    expect(dealt.publicChatClearedAt).not.toBeNull();
    const views = [
      viewOf(dealt, { kind: 'st' }),
      viewOf(dealt, { kind: 'player', seat: 1 }),
      viewOf(dealt, { kind: 'spectator' }),
    ];
    for (const view of views) expect(view.chatClearedAt).toBe(dealt.publicChatClearedAt);
  });

  it('夜间公共频道锁定带 lockedReason=night', () => {
    const state = dealtGame();
    const view = viewOf(state, { kind: 'player', seat: 1 });
    const publicChannel = view.channels.find((item) => item.id === 'public');
    expect(publicChannel).toMatchObject({ canWrite: false, lockedReason: 'night' });
  });

  it('私聊进行中：与说书人私聊只读并标 lockedReason=whisper，公聊可写（§17.3）', () => {
    const state = toDay();
    state.whispers = [{ id: 'w-busy', a: 1, b: 2, startedAt: 100, closedAt: null, closedBy: null }];
    const view = viewOf(state, { kind: 'player', seat: 1 });
    expect(view.channels.find((item) => item.id === 'dm:st:1')).toMatchObject({
      canWrite: false,
      lockedReason: 'whisper',
    });
    expect(view.channels.find((item) => item.id === 'public')?.canWrite).toBe(true);
    // 说书人多槽：同一频道对说书人仍可写。
    const stView = viewOf(state, { kind: 'st' });
    expect(stView.channels.find((item) => item.id === 'dm:st:1')?.canWrite).toBe(true);

    state.whispers = [];
    expect(
      viewOf(state, { kind: 'player', seat: 1 }).channels.find((item) => item.id === 'dm:st:1')
        ?.canWrite,
    ).toBe(true);
  });

  it('me.canAct 按阶段快照', () => {
    const lobby = lobbyWithPlayers();
    const lobbyView = viewOf(lobby, { kind: 'player', seat: 1 });
    expect(lobbyView.me.canAct).toEqual({ nominate: false, vote: false, whisper: false });

    const nightView = viewOf(dealtGame(), { kind: 'player', seat: 1 });
    expect(nightView.me.canAct).toEqual({ nominate: false, vote: false, whisper: false });

    const day = toDay();
    const dayView = viewOf(day, { kind: 'player', seat: 1 });
    expect(dayView.me.canAct).toEqual({ nominate: true, vote: false, whisper: true });

    const voting = votingState();
    const voter = viewOf(voting, { kind: 'player', seat: 3 });
    expect(voter.me.canAct.vote).toBe(true);
    const voted = viewOf(voting, { kind: 'player', seat: 1 });
    expect(voted.me.canAct).toMatchObject({ nominate: false, vote: false });

    const st = viewOf(voting, { kind: 'st' });
    expect(st.me.canAct).toEqual({ nominate: false, vote: false, whisper: false });
  });

  it('voting 明细（threshold / votes / pendingSeats）对三类收件人一致', () => {
    const state = votingState();
    const views = [
      viewOf(state, { kind: 'st' }),
      viewOf(state, { kind: 'player', seat: 1 }),
      viewOf(state, { kind: 'player', seat: 3 }),
      viewOf(state, { kind: 'spectator' }),
    ];
    for (const view of views) {
      expect(view.voting).toMatchObject({
        threshold: 3,
        votes: [
          { seat: 1, kind: 'for' },
          { seat: 2, kind: 'for' },
        ],
        pendingSeats: [3, 4, 5],
      });
      // 票型只有单枚举三态，不再下发 inFavor。
      expect(JSON.stringify(view.voting)).not.toContain('inFavor');
    }
    expect(views[0]!.nominations.at(-1)).toMatchObject({
      nominatorSeat: 1,
      nomineeSeat: 3,
      result: 'pending',
    });
  });

  it('反对票计入明细但不计入赞成票数', () => {
    let state = votingState();
    state = must(state, 'p3', 'vote.cast', { kind: 'against' });
    const view = viewOf(state, { kind: 'player', seat: 4 });
    expect(view.voting?.votes.at(-1)).toEqual({ seat: 3, kind: 'against' });
    expect(view.voting?.votes.filter((vote) => vote.kind !== 'against')).toHaveLength(2);
    expect(view.me.canAct.vote).toBe(true);
  });

  it('亡灵票在投票明细里标 ghost，并用掉 ghostVoteUsed', () => {
    let state = votingState();
    state = structuredClone(state);
    state.seats[3]!.alive = false;
    state = must(state, 'p4', 'vote.cast', { kind: 'for' });
    const view = viewOf(state, { kind: 'player', seat: 4 });
    expect(view.voting?.votes.at(-1)).toEqual({ seat: 4, kind: 'ghost' });
    expect(view.me.ghostVoteUsed).toBe(true);
    expect(view.seats[3]).toMatchObject({ alive: false, ghostVoteUsed: true });
  });

  it('nominatedToday 与 hasNominatedToday 都是公开字段', () => {
    const state = votingState();
    for (const viewer of [
      { kind: 'st' as const },
      { kind: 'player' as const, seat: 5 },
      { kind: 'spectator' as const },
    ]) {
      const view = viewOf(state, viewer);
      expect(view.seats[0]).toMatchObject({ hasNominatedToday: true, nominatedToday: false });
      expect(view.seats[2]).toMatchObject({ nominatedToday: true, hasNominatedToday: false });
    }
    const nextDay = toDay(must(state, 'st', 'vote.resolve'));
    expect(nextDay.seats.every((seat) => !seat.hasNominatedToday && !seat.nominatedToday)).toBe(
      true,
    );
  });

  it('connected 由 presence 注入，三类收件人都可见', () => {
    const state = publicScenario();
    const connected = (seat: number) => seat !== 2;
    for (const viewer of [
      { kind: 'st' as const },
      { kind: 'player' as const, seat: 1 },
      { kind: 'spectator' as const },
    ]) {
      const view = viewOf(state, viewer, { connected });
      expect(view.seats.find((seat) => seat.index === 1)?.connected).toBe(true);
      expect(view.seats.find((seat) => seat.index === 2)?.connected).toBe(false);
    }
    const offline = viewOf(state, { kind: 'player', seat: 1 }, { connected: () => false });
    expect(offline.seats.every((seat) => !seat.connected)).toBe(true);
  });

  it('timer 只给 endsAt，阶段切换后清空；serverNow 跟随注入时间', () => {
    const state = toDay();
    const set = must(
      state,
      'st',
      'timer.set',
      { kind: 'discussion', seconds: 300 },
      { now: 1_000 },
    );
    expect(set.timer).toEqual({ kind: 'discussion', endsAt: 301_000 });
    const view = viewOf(set, { kind: 'player', seat: 1 }, { now: 2_000 });
    expect(view.serverNow).toBe(2_000);
    expect(view.timer).toEqual({ kind: 'discussion', endsAt: 301_000 });
    expect(JSON.stringify(view.timer)).not.toContain('remaining');

    const nextPhase = must(set, 'st', 'phase.advance', {}, { now: 3_000 });
    expect(nextPhase.timer).toBeNull();
    expect(viewOf(nextPhase, { kind: 'st' }, { now: 3_000 }).timer).toBeNull();
  });

  it('非说书人不能设置计时器，非法座位投影直接报错', () => {
    const state = toDay();
    expect(act(state, 'p1', 'timer.set', { kind: 'discussion', seconds: 60 })).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
    // §2.5.2：旁观者（未就座）在授权阶段就被拒绝，不再走到 NOT_SEATED。
    expect(act(state, 'p9', 'role.ack')).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FORBIDDEN' },
    });
    expect(() => viewOf(state, { kind: 'player', seat: 99 })).toThrow(/不存在/);
  });

  it('notices 只由公开状态派生', () => {
    const night = viewOf(dealtGame(), { kind: 'player', seat: 1 });
    expect(night.notices).toContain('夜间公共频道已锁定，只能与说书人私聊');

    const hidden = viewOf(hiddenScenario(), { kind: 'player', seat: 5 });
    expect(hidden.notices).toContain('本局耳语关系已隐藏，只有参与者与说书人可见');

    const day = viewOf(toDay(), { kind: 'player', seat: 1 });
    expect(day.notices).toEqual([]);

    // 处决结果作为公开公告进入 notices（不泄露任何隐藏信息）。
    let executed = toDay();
    executed = must(executed, 'st', 'phase.advance');
    executed = must(executed, 'p1', 'nomination.make', { nominee: 2 });
    executed = must(executed, 'p1', 'vote.cast');
    executed = must(executed, 'p2', 'vote.cast');
    executed = must(executed, 'p3', 'vote.cast');
    executed = must(executed, 'st', 'vote.resolve');
    executed = must(executed, 'st', 'phase.advance');
    expect(viewOf(executed, { kind: 'spectator' }).notices).toContain('2 号已被处决');
  });
});

describe('剧本摘要与配比来源（D26 / v1.12）', () => {
  it('剧本自带配比表时标 script，且只给当前人数的一行', () => {
    const info = scriptInfo(testScript, 5);
    expect(info).toMatchObject({
      id: 'tb-test',
      name: '测试剧本',
      isCustom: false,
      roleCount: testScript.roles.length,
      compositionSource: 'script',
    });
    expect(info.composition).toEqual([
      { team: 'townsfolk', count: 3 },
      { team: 'outsider', count: 0 },
      { team: 'minion', count: 1 },
      { team: 'demon', count: 1 },
    ]);

    const view = viewOf(lobbyWithPlayers(), { kind: 'spectator' });
    expect(view.script.compositionSource).toBe('script');
    expect(view.script.composition.find((entry) => entry.team === 'townsfolk')?.count).toBe(3);
  });

  it('缺少配比表或当前人数不在表内时按官方公式派生并标 derived', () => {
    const derived = scriptInfo({ ...testScript, setupRatios: [] }, 9);
    expect(derived.compositionSource).toBe('derived');
    expect(derived.composition).toEqual(deriveComposition(9));
    expect(derived.composition).toEqual([
      { team: 'townsfolk', count: 5 },
      { team: 'outsider', count: 2 },
      { team: 'minion', count: 1 },
      { team: 'demon', count: 1 },
    ]);

    // 剧本只有 5 人配比表，15 人局只能派生。
    const missing = scriptInfo(testScript, 15);
    expect(missing.compositionSource).toBe('derived');
    expect(missing.composition).toEqual(deriveComposition(15));
    expect(missing.composition.find((entry) => entry.team === 'minion')?.count).toBe(3);

    const view = project(
      lobbyWithPlayers(15),
      { kind: 'player', seat: 1 },
      {
        now: 1,
        script: testScript,
      },
    );
    expect(view.script.compositionSource).toBe('derived');
  });
});

describe('耳语关系投影（D19）', () => {
  it('public 模式下第三方可见耳语关系', () => {
    const state = publicScenario();
    const view = viewOf(state, { kind: 'player', seat: 5 });
    expect(view.whispers).toHaveLength(1);
    expect(view.whispers[0]).toMatchObject({ a: 1, b: 2 });
  });

  it('hidden 模式下第三方耳语列表为空，说书人仍为全量', () => {
    const state = hiddenScenario();
    const third = viewOf(state, { kind: 'player', seat: 5 });
    expect(third.whispers).toEqual([]);
    expect(JSON.stringify(third)).not.toContain('"a":1');

    const participant = viewOf(state, { kind: 'player', seat: 2 });
    expect(participant.whispers).toHaveLength(1);

    const st = viewOf(state, { kind: 'st' });
    expect(st.whispers).toHaveLength(1);
    expect(st.whispers[0]).toMatchObject({ a: 1, b: 2 });

    const spectator = viewOf(state, { kind: 'spectator' });
    expect(spectator.whispers).toEqual([]);
  });

  it('重连快照与在线投影同源（同一状态两次投影完全一致）', () => {
    const state = publicScenario();
    const first = viewOf(state, { kind: 'player', seat: 4 });
    const second = viewOf(structuredClone(state), { kind: 'player', seat: 4 });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.seq).toBe(state.seq);
  });
});

describe('GameView 可被契约校验', () => {
  it('三类视图都能通过 GameViewSchema', () => {
    const state = publicScenario();
    const views: GameView[] = [
      viewOf(state, { kind: 'st' }),
      viewOf(state, { kind: 'player', seat: 1 }),
      viewOf(state, { kind: 'spectator' }),
    ];
    for (const view of views) {
      expect(GameViewSchema.safeParse(view).success).toBe(true);
    }
  });
});
