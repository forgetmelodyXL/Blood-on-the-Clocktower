import {
  SPECTATOR_SEAT,
  channelIdKey,
  engineError,
  officialRatio,
  parseChannelId,
  seatVisibility,
  seatsVisibility,
  type EngineError,
  type GameEvent,
  type GameTruth,
  type Nomination,
  type ParsedCommand,
  type Phase,
  type Seat,
  type SetupRatio,
  type Team,
  type VoteKind,
} from '@botc/contracts';
import { planChannels } from './channels';
import { chatVisibility, normalizeChatText } from './chat';
import { createEmitter, isStoryteller, seatOf, type Emit } from './state';
import {
  WHISPER_DECLINE_COOLDOWN_MS,
  WHISPER_INVITE_LIMIT,
  WHISPER_INVITE_TTL_MS,
  activeWhisperFor,
  closeWhispers,
  pushSystemChat,
  sweepWhispers,
  whisperVisibility,
} from './whisper';
import type { ActorContext, EngineResult, ScriptRoleRule } from './types';

const CLOSE_ON_PHASE = new Set<Phase>(['voting', 'execution', 'night', 'dawn', 'ended']);

/**
 * 旁观者仍可用的命令：`seat.take` 是大厅成员准入本身（未就座即旁观），
 * `chat.send` 的频道权限完全由 `planChannels` 判定。其余对局命令一律拒绝。
 */
const SPECTATOR_COMMANDS: ReadonlySet<string> = new Set(['seat.take', 'chat.send']);

function setPhase(
  state: GameTruth,
  phase: Phase,
  ctx: ActorContext,
  emit: Emit,
  day?: number,
): void {
  state.phase = phase;
  if (day !== undefined) state.day = day;
  // 阶段切换隐式清空计时器（与回放口径一致），不额外发事件。
  state.timer = null;
  if (phase === 'day') {
    for (const seat of state.seats) {
      seat.nominatedToday = false;
      seat.hasNominatedToday = false;
    }
  }
  if (CLOSE_ON_PHASE.has(phase)) {
    closeWhispers(state, ctx.now, 'phase', null, emit);
    state.whisperInvites = [];
  }
  emit('PhaseChanged', { phase, day: state.day }, 'public');
}

function fail(code: EngineError['code'], message: string): EngineError {
  return engineError(code, message);
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const current = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = current;
  }
  return copy;
}

function fallbackRatio(players: number): SetupRatio {
  // 导入剧本没有配比表（D26）：按官方公式派生；<5 人的测试局沿用最小可用配比。
  const official = officialRatio(players);
  if (official) return official;
  if (players <= 2) {
    return { players, townsfolk: 0, outsider: 0, minion: 1, demon: 1, travelers: 0 };
  }
  return { players, townsfolk: players - 2, outsider: 0, minion: 1, demon: 1, travelers: 0 };
}

function ratioFor(players: number, ctx: ActorContext): SetupRatio {
  return ctx.script.setupRatios.find((item) => item.players === players) ?? fallbackRatio(players);
}

/** 把本局已选角色的 setup 位移叠加到基础配比。 */
function withSetup(base: SetupRatio, roles: ScriptRoleRule[]): SetupRatio {
  const next: SetupRatio = { ...base };
  for (const role of roles) {
    if (!role.setup) continue;
    next.townsfolk += role.setup.townsfolk;
    next.outsider += role.setup.outsider;
    next.minion += role.setup.minion;
    next.demon += role.setup.demon;
  }
  return next;
}

function countTeams(roles: ScriptRoleRule[]): Record<Team, number> {
  const counts: Record<Team, number> = {
    townsfolk: 0,
    outsider: 0,
    minion: 0,
    demon: 0,
    traveler: 0,
    fabled: 0,
  };
  for (const role of roles) counts[role.team] += 1;
  return counts;
}

/** 配板校验：阵营分布必须等于基础配比叠加 setup 位移后的结果。 */
function validateComposition(
  base: SetupRatio,
  roles: ScriptRoleRule[],
  occupied: number,
): EngineError | null {
  const expected = withSetup(base, roles);
  const actual = countTeams(roles);
  if (roles.length !== occupied || expected.players !== occupied) {
    return fail('INVALID_COMMAND', '配比人数与就座人数不一致');
  }
  if (expected.townsfolk + expected.outsider + expected.minion + expected.demon !== occupied) {
    return fail('INVALID_COMMAND', '配比位移后总人数与就座人数不一致');
  }
  for (const team of ['townsfolk', 'outsider', 'minion', 'demon'] as const) {
    if (expected[team] < 0 || actual[team] !== expected[team]) {
      return fail(
        'INVALID_COMMAND',
        `配板不符合 ${occupied} 人配比：${team} 应为 ${Math.max(expected[team], 0)}，实际 ${actual[team]}`,
      );
    }
  }
  return null;
}

function pickRoles(
  state: GameTruth,
  ctx: ActorContext,
  ratio: SetupRatio,
): ScriptRoleRule[] | EngineError {
  const staff = ctx.script.roles;
  const take = (
    team: Team,
    count: number,
    usable?: (role: ScriptRoleRule) => boolean,
  ): ScriptRoleRule[] | EngineError => {
    const pool = shuffle(
      staff.filter((role) => role.team === team && (!usable || usable(role))),
      ctx.random,
    );
    if (pool.length < count) {
      return fail('INVALID_COMMAND', `剧本缺少 ${team} 角色（需要 ${count} 名）`);
    }
    return pool.slice(0, count);
  };

  const demons = take('demon', ratio.demon);
  if (!Array.isArray(demons)) return demons;
  // 男爵这类会改配比的爪牙必须先确认"位移后人数不为负"才可入池，
  // 否则 2 人局等极端配比会随机抽到它而发牌失败。
  const minions = take('minion', ratio.minion, (role) => {
    const zone = role.setup;
    return (
      ratio.townsfolk + (zone?.townsfolk ?? 0) >= 0 && ratio.outsider + (zone?.outsider ?? 0) >= 0
    );
  });
  if (!Array.isArray(minions)) return minions;

  // 男爵等爪牙会改配比：先定恶魔/爪牙，再用它们的位移调整镇民与外来者数量。
  const expected = withSetup(ratio, [...demons, ...minions]);
  if (expected.townsfolk < 0 || expected.outsider < 0) {
    return fail('INVALID_COMMAND', 'setup 位移后镇民/外来者人数为负');
  }
  const outsiders = take('outsider', expected.outsider);
  if (!Array.isArray(outsiders)) return outsiders;
  const townsfolk = take('townsfolk', expected.townsfolk);
  if (!Array.isArray(townsfolk)) return townsfolk;

  const chosen = [...demons, ...minions, ...outsiders, ...townsfolk];
  const occupied = state.seats.filter((seat) => seat.userId !== null).length;
  const invalid = validateComposition(ratio, chosen, occupied);
  if (invalid) return invalid;
  return chosen;
}

function buildNightQueue(state: GameTruth, ctx: ActorContext, emit: Emit): void {
  const roster = ctx.script.roles;
  const steps = state.seats
    .filter((seat): seat is Seat & { trueRoleId: string } => seat.trueRoleId !== null)
    .flatMap((seat) => {
      const rule = roster.find((role) => role.id === seat.trueRoleId);
      if (!rule) return [];
      const order = state.day === 1 ? rule.firstNight : rule.otherNight;
      if (order <= 0) return [];
      return [{ order, seat, rule }];
    })
    .sort((a, b) => a.order - b.order || a.seat.index - b.seat.index);

  state.nightQueue = steps.map(({ seat, rule }) => ({
    id: ctx.ids(),
    night: state.day,
    roleId: rule.id,
    seatIndex: seat.index,
    prompt: rule.prompt,
    status: 'pending' as const,
  }));
  emit('NightQueueBuilt', { steps: state.nightQueue.map((step) => ({ ...step })) }, 'st');
}

function dealRoles(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'game.deal' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以发牌');
  if (state.phase !== 'lobby') return fail('PHASE_NOT_ALLOWED', '只有大厅阶段可以发牌');

  const occupied = state.seats.filter((seat) => seat.userId !== null);
  if (occupied.length < 2) return fail('PHASE_NOT_ALLOWED', '至少需要 2 名玩家');

  const assignments = command.payload.assignments;
  let roles: Array<{ seat: number; trueRoleId: string; shownRoleId?: string }>;
  if (assignments && assignments.length > 0) {
    const covered = new Set(assignments.map((item) => item.seat));
    for (const seat of occupied) {
      if (!covered.has(seat.index)) return fail('INVALID_COMMAND', '发牌遗漏座位');
    }
    for (const item of assignments) {
      const seat = state.seats.find((s) => s.index === item.seat);
      if (!seat?.userId) return fail('SEAT_INVALID', '发牌座位不存在或未就座');
      if (!ctx.script.roles.some((role) => role.id === item.trueRoleId)) {
        return fail('INVALID_COMMAND', `未知角色 ${item.trueRoleId}`);
      }
    }
    roles = assignments;
  } else {
    const ratio =
      ctx.script.setupRatios.find((item) => item.players === occupied.length) ??
      fallbackRatio(occupied.length);
    const picked = pickRoles(state, ctx, ratio);
    if (!Array.isArray(picked)) return picked;
    const ordered = shuffle(occupied, ctx.random);
    roles = ordered.map((seat, i) => ({
      seat: seat.index,
      trueRoleId: picked[i]!.id,
      shownRoleId: picked[i]!.id,
    }));
  }

  const trueRoleIds = roles.map((item) => item.trueRoleId);
  if (new Set(trueRoleIds).size !== trueRoleIds.length) {
    return fail('INVALID_COMMAND', '同一角色不能重复上板');
  }
  const pickedRules = trueRoleIds.map((id) => ctx.script.roles.find((role) => role.id === id)!);
  const composition = validateComposition(
    ratioFor(occupied.length, ctx),
    pickedRules,
    occupied.length,
  );
  if (composition) return composition;

  for (const item of roles) {
    const seat = state.seats.find((s) => s.index === item.seat)!;
    const rule = ctx.script.roles.find((role) => role.id === item.trueRoleId)!;
    const shownRoleId = item.shownRoleId ?? item.trueRoleId;
    const alignment = rule.team === 'minion' || rule.team === 'demon' ? 'evil' : 'good';
    seat.trueRoleId = item.trueRoleId;
    seat.shownRoleId = shownRoleId;
    seat.alignment = alignment;
    seat.alive = true;
    seat.ghostVoteUsed = false;
    seat.nominatedToday = false;
    seat.hasNominatedToday = false;
    seat.tokens = [];
    emit(
      'RoleAssigned',
      { seat: seat.index, trueRoleId: item.trueRoleId, shownRoleId, alignment },
      'st',
    );
  }

  state.day = 1;
  // 发牌即离开等待厅：公共频道从第一天重新开始。历史只打时间标记，不删聊天记录。
  state.publicChatClearedAt = ctx.now;
  buildNightQueue(state, ctx, emit);
  emit('PublicChatCleared', { clearedAt: ctx.now }, 'public');
  emit('RolesDealt', { count: occupied.length }, 'public');
  setPhase(state, 'night', ctx, emit, 1);
  return null;
}

function advanceNight(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'night.next' | 'phase.advance' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以推进夜晚');
  if (state.phase !== 'night') return fail('PHASE_NOT_ALLOWED', '当前不是夜晚');

  const step = state.nightQueue.find((item) => item.status === 'pending');
  const note = command.type === 'night.next' ? (command.payload.note ?? null) : null;
  if (step) {
    step.status = 'done';
    state.nightLog.push({
      id: step.id,
      night: step.night,
      roleId: step.roleId,
      seatIndex: step.seatIndex,
      actorSeat: step.seatIndex,
      text: note ?? '',
      at: ctx.now,
    });
    emit(
      'NightStepResolved',
      { stepId: step.id, roleId: step.roleId, seatIndex: step.seatIndex, note },
      'st',
    );
    // §2.5 I4：信息单播给该座位，同时是玩家日志里"我收到的夜间信息"的唯一来源（D44）。
    const info = note?.trim();
    if (step.seatIndex !== null) {
      // 唤醒只给该座位（D46）：不带角色/步骤名，日志侧与 NightInfoDelivered 去重。
      emit(
        'PlayerWoken',
        { seat: step.seatIndex, night: step.night },
        seatVisibility(step.seatIndex),
      );
      if (info) {
        emit(
          'NightInfoDelivered',
          { seat: step.seatIndex, text: info },
          seatVisibility(step.seatIndex),
        );
      }
    }
  }
  if (!state.nightQueue.some((item) => item.status === 'pending')) {
    setPhase(state, 'dawn', ctx, emit);
  }
  return null;
}

/** D47：ST 专属终态，任意非 ended 阶段可执行；不可逆，结束后全只读。 */
function endGame(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以结束对局');
  setPhase(state, 'ended', ctx, emit);
  emit('GameEnded', { endedBy: ctx.userId, endedAt: ctx.now }, 'public');
  return null;
}

function advancePhase(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以推进阶段');
  switch (state.phase) {
    case 'lobby':
      return fail('PHASE_NOT_ALLOWED', '请先发牌');
    case 'setup':
      setPhase(state, 'night', ctx, emit, 1);
      return null;
    case 'night':
      return advanceNight(state, { type: 'phase.advance', id: '', payload: {} }, ctx, emit);
    case 'dawn':
      setPhase(state, 'day', ctx, emit);
      return null;
    case 'day':
      setPhase(state, 'nomination', ctx, emit);
      return null;
    case 'nomination':
      if (state.nominations.some((item) => item.result === 'pending')) {
        setPhase(state, 'voting', ctx, emit);
        return null;
      }
      // 说书人结束提名：先按当日票数判定处决，再进入 execution 阶段。
      resolveExecution(state, ctx, emit);
      setPhase(state, 'execution', ctx, emit);
      return null;
    case 'voting':
      return fail('PHASE_NOT_ALLOWED', '请先结算投票');
    case 'execution': {
      state.day += 1;
      buildNightQueue(state, ctx, emit);
      setPhase(state, 'night', ctx, emit);
      return null;
    }
    case 'ended':
      return fail('GAME_ENDED', '对局已结束');
  }
}

function makeNomination(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'nomination.make' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (state.phase !== 'day' && state.phase !== 'nomination') {
    return fail('PHASE_NOT_ALLOWED', '当前阶段不能提名');
  }
  const nominator = seatOf(state, ctx.userId);
  if (!nominator) return fail('NOT_SEATED', '未就座玩家不能提名');
  if (!nominator.alive) return fail('NOMINATION_NOT_ALLOWED', '死者不能提名');
  if (nominator.hasNominatedToday) return fail('NOMINATION_NOT_ALLOWED', '今日已提名');
  if (command.payload.nominee === nominator.index) {
    return fail('NOMINATION_NOT_ALLOWED', '不能提名自己');
  }
  const nominee = state.seats.find((seat) => seat.index === command.payload.nominee);
  if (!nominee || !nominee.userId) return fail('SEAT_INVALID', '被提名人不存在');
  if (!nominee.alive) return fail('NOMINATION_NOT_ALLOWED', '死者不能被提名');
  if (
    state.nominations.some((item) => item.day === state.day && item.nomineeSeat === nominee.index)
  ) {
    return fail('NOMINATION_NOT_ALLOWED', '该玩家今日已被提名');
  }

  nominator.hasNominatedToday = true;
  nominee.nominatedToday = true;
  const nomination: Nomination = {
    id: ctx.ids(),
    day: state.day,
    nominatorSeat: nominator.index,
    nomineeSeat: nominee.index,
    kind: 'execution',
    votes: [],
    result: 'pending',
  };
  state.nominations.push(nomination);
  emit(
    'NominationMade',
    {
      nominationId: nomination.id,
      nominatorSeat: nomination.nominatorSeat,
      nomineeSeat: nomination.nomineeSeat,
      kind: nomination.kind,
    },
    'public',
  );
  setPhase(state, 'voting', ctx, emit);
  return null;
}

function castVote(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'vote.cast' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (state.phase !== 'voting') return fail('PHASE_NOT_ALLOWED', '当前不在投票阶段');
  const nomination = state.nominations.find((item) => item.result === 'pending');
  if (!nomination) return fail('PHASE_NOT_ALLOWED', '没有待结算的提名');
  const voter = seatOf(state, ctx.userId);
  if (!voter) return fail('NOT_SEATED', '未就座玩家不能投票');

  const already = nomination.votes.find((vote) => vote.seat === voter.index);
  if (already) return fail('VOTE_NOT_ALLOWED', '已经投过票');

  const desired = command.payload.kind ?? 'for';
  let kind: VoteKind = desired;
  if (!voter.alive) {
    // 亡灵票是"一次性的赞成票"，没有反对分支（v1.12 单枚举）。
    if (desired === 'against') return fail('VOTE_NOT_ALLOWED', '亡灵票只能投赞成');
    if (voter.ghostVoteUsed) return fail('VOTE_NOT_ALLOWED', '亡灵票已用完');
    voter.ghostVoteUsed = true;
    kind = 'ghost';
  }

  nomination.votes.push({ seat: voter.index, kind });
  emit('VoteCast', { nominationId: nomination.id, seat: voter.index, kind }, 'public');
  return null;
}

/** 当日投票阈值：存活就座数的一半向下取整 + 1。 */
function thresholdOf(state: GameTruth): number {
  const aliveCount = state.seats.filter((seat) => seat.userId !== null && seat.alive).length;
  return Math.floor(aliveCount / 2) + 1;
}

function forCountOf(nomination: Nomination): number {
  return nomination.votes.filter((vote) => vote.kind !== 'against').length;
}

function resolveVote(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以结算投票');
  if (state.phase !== 'voting') return fail('PHASE_NOT_ALLOWED', '当前不在投票阶段');
  const nomination = state.nominations.find((item) => item.result === 'pending');
  if (!nomination) return fail('PHASE_NOT_ALLOWED', '没有待结算的提名');

  const threshold = thresholdOf(state);
  const forCount = forCountOf(nomination);
  const result = forCount >= threshold ? 'passed' : 'failed';
  nomination.result = result;
  emit(
    'NominationResolved',
    { nominationId: nomination.id, result, forCount, threshold },
    'public',
  );
  // 结算后回到提名阶段：一天可有多轮提名，处决在进入 execution 时统一判定。
  setPhase(state, 'nomination', ctx, emit);
  return null;
}

/** 进入处决阶段时结算当日全部提名：最高赞成票处决；平票或无人过阈值不处决。 */
function resolveExecution(state: GameTruth, ctx: ActorContext, emit: Emit): void {
  const day = state.day;
  const passed = state.nominations.filter(
    (item) => item.day === day && item.kind === 'execution' && item.result === 'passed',
  );
  if (passed.length === 0) {
    state.executions.push({ day, seat: null, reason: 'none' });
    emit('ExecutionResolved', { day, seat: null, reason: 'none' }, 'public');
    return;
  }

  const max = Math.max(...passed.map(forCountOf));
  const top = passed.filter((item) => forCountOf(item) === max);
  if (top.length > 1) {
    const threshold = thresholdOf(state);
    for (const nomination of top) {
      nomination.result = 'tied';
      emit(
        'NominationResolved',
        { nominationId: nomination.id, result: 'tied', forCount: max, threshold },
        'public',
      );
    }
    state.executions.push({ day, seat: null, reason: 'tie' });
    emit('ExecutionResolved', { day, seat: null, reason: 'tie' }, 'public');
    return;
  }

  const winner = top[0]!;
  const nominee = state.seats.find((seat) => seat.index === winner.nomineeSeat);
  const executedSeat = nominee?.alive ? nominee.index : null;
  if (nominee && nominee.alive) {
    nominee.alive = false;
    emit('SeatDied', { seat: nominee.index, cause: 'execution' }, 'public');
  }
  state.executions.push({ day, seat: executedSeat, reason: 'highest' });
  emit('ExecutionResolved', { day, seat: executedSeat, reason: 'highest' }, 'public');
}

function sendChat(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'chat.send' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  const channel = parseChannelId(command.payload.channel);
  if (!channel) return fail('INVALID_COMMAND', '频道 id 不合法');

  const me = seatOf(state, ctx.userId);
  const kind = isStoryteller(state, ctx) ? 'st' : me ? 'player' : 'spectator';
  const seat = me?.index ?? SPECTATOR_SEAT;
  const plan = planChannels(state, seat, kind);
  const entry = plan.text.find((item) => channelIdKey(item.channel) === command.payload.channel);
  if (!entry) return fail('CHANNEL_CLOSED', '当前阶段不可用该频道');
  if (!entry.canWrite) return fail('CHANNEL_CLOSED', '该频道只读');

  const text = normalizeChatText(command.payload.text);
  if (!text) return fail('INVALID_COMMAND', '消息不能为空');
  const message = {
    id: ctx.ids(),
    channel: command.payload.channel,
    senderSeat: me?.index ?? null,
    text,
    at: ctx.now,
  };
  state.chats.push({
    id: message.id,
    channel: message.channel,
    senderSeat: message.senderSeat,
    text,
    at: message.at,
  });
  // 先落库后广播由 API 层保证；这里只决定"发给谁"，且必须与频道计划同源。
  emit(
    'ChatMessageSent',
    { messageId: message.id, channel, senderSeat: message.senderSeat, text },
    chatVisibility(state, channel),
  );
  return null;
}

function addToken(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'st.token.add' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以加标记');
  const seat = state.seats.find((item) => item.index === command.payload.seat);
  if (!seat) return fail('SEAT_INVALID', '座位不存在');
  seat.tokens.push(command.payload.token);
  emit('TokenAdded', { seat: seat.index, token: command.payload.token }, 'st');
  return null;
}

function updateSettings(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'game.settings.update' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  // D19：非房主 / 阶段不对 / 已锁定 一律返回同一错误码，避免探测阶段与设置值。
  if (state.phase !== 'lobby' || !isStoryteller(state, ctx)) {
    return fail('SETTINGS_LOCKED', '房间设置已锁定');
  }
  const next = command.payload.settings;
  const occupied = state.seats.filter((seat) => seat.userId !== null);
  if (next.maxPlayers < occupied.length || occupied.some((seat) => seat.index > next.maxPlayers)) {
    return fail('MAX_PLAYERS_BELOW_SEATED', `人数上限不能低于已入座人数（${occupied.length}）`);
  }
  state.settings = { ...next };
  emit('SettingsUpdated', { settings: state.settings }, 'public');
  return null;
}

function inviteWhisper(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'whisper.invite' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (state.phase !== 'day' && state.phase !== 'nomination') {
    return fail('PHASE_NOT_ALLOWED', '当前阶段不能发起耳语');
  }
  if (!state.settings.playerWhisperEnabled) {
    return fail('PHASE_NOT_ALLOWED', '本局已关闭玩家耳语');
  }
  const me = seatOf(state, ctx.userId);
  if (!me) return fail('NOT_SEATED', '未就座玩家不能发起耳语');
  const target = state.seats.find((seat) => seat.index === command.payload.seat);
  if (!target?.userId || target.index === me.index) {
    return fail('WHISPER_UNAVAILABLE', '对方暂时无法接受耳语');
  }
  // D40：发起方自己占线直接拒绝；对方占线不预判，邀请照常送达，接受时再判定。
  const active = activeWhisperFor(state, me.index);
  if (active) {
    const peer = active.a === me.index ? active.b : active.a;
    return fail('WHISPER_SELF_BUSY', `你正在与 ${peer} 号私聊，先退出才能发起新的私聊`);
  }
  if (
    state.whisperCooldowns.some(
      (item) => item.fromSeat === me.index && item.toSeat === target.index && item.until > ctx.now,
    )
  ) {
    return fail('WHISPER_UNAVAILABLE', '对方暂时无法接受耳语');
  }
  const recent = state.whisperInviteLog.filter((item) => item.seat === me.index);
  if (recent.length >= WHISPER_INVITE_LIMIT) {
    return fail('WHISPER_RATE_LIMITED', '发起耳语过于频繁');
  }

  // 待处理邀请每座位最多 1 条：新邀请覆盖收件人此前收到的邀请（D40）。
  state.whisperInvites = state.whisperInvites.filter((item) => item.toSeat !== target.index);
  const invite = {
    id: ctx.ids(),
    fromSeat: me.index,
    toSeat: target.index,
    createdAt: ctx.now,
    expiresAt: ctx.now + WHISPER_INVITE_TTL_MS,
  };
  state.whisperInvites.push(invite);
  state.whisperInviteLog.push({ seat: me.index, at: ctx.now });
  // 双方都要收到：发起方用于多端同步与"等待对方接受"提示（§2.6 分组广播）。
  emit(
    'WhisperInvited',
    { inviteId: invite.id, fromSeat: invite.fromSeat, toSeat: invite.toSeat },
    seatsVisibility([me.index, target.index]),
  );
  return null;
}

function acceptWhisper(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'whisper.accept' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  const me = seatOf(state, ctx.userId);
  if (!me) return fail('NOT_SEATED', '未就座玩家不能接受耳语');
  const invite = state.whisperInvites.find((item) => item.id === command.payload.inviteId);
  if (!invite || invite.toSeat !== me.index) {
    return fail('WHISPER_UNAVAILABLE', '邀请已失效');
  }
  // D40：接受时任一方占线都返回 PEER_BUSY；hidden 下与"被拒/离线"合并为 UNAVAILABLE。
  const selfBusy = activeWhisperFor(state, me.index);
  const inviterBusy = activeWhisperFor(state, invite.fromSeat);
  if (selfBusy || inviterBusy) {
    if (state.settings.whisperVisibility === 'hidden') {
      return fail('WHISPER_UNAVAILABLE', '暂时无法接通');
    }
    return fail(
      'WHISPER_PEER_BUSY',
      selfBusy ? '你正在另一个私聊中，先退出当前私聊再接受' : '对方正在另一个私聊中，请稍后再试',
    );
  }

  // 只清掉这一对之间的邀请：邀请方其它待回应邀请保留，接受时会按占线拒绝（D40）。
  state.whisperInvites = state.whisperInvites.filter(
    (item) =>
      !(
        (item.fromSeat === invite.fromSeat && item.toSeat === invite.toSeat) ||
        (item.fromSeat === invite.toSeat && item.toSeat === invite.fromSeat)
      ),
  );
  const whisper = {
    id: ctx.ids(),
    a: invite.fromSeat,
    b: invite.toSeat,
    startedAt: ctx.now,
    closedAt: null,
    closedBy: null,
  };
  state.whispers.push(whisper);
  const visible = whisperVisibility(state, whisper);
  emit('WhisperOpened', { whisperId: whisper.id, a: whisper.a, b: whisper.b }, visible);
  if (visible === 'public') {
    pushSystemChat(
      state,
      whisper,
      'open',
      `${whisper.a} 号与 ${whisper.b} 号开始私聊`,
      ctx.now,
      emit,
    );
  }
  return null;
}

function declineWhisper(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'whisper.decline' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  const me = seatOf(state, ctx.userId);
  if (!me) return fail('NOT_SEATED', '未就座玩家不能拒绝耳语');
  const invite = state.whisperInvites.find((item) => item.id === command.payload.inviteId);
  if (!invite || invite.toSeat !== me.index) {
    return fail('WHISPER_UNAVAILABLE', '邀请已失效');
  }
  state.whisperInvites = state.whisperInvites.filter((item) => item.id !== invite.id);
  state.whisperCooldowns.push({
    fromSeat: invite.fromSeat,
    toSeat: invite.toSeat,
    until: ctx.now + WHISPER_DECLINE_COOLDOWN_MS,
  });
  emit(
    'WhisperDeclined',
    { inviteId: invite.id, fromSeat: invite.fromSeat },
    `seat:${invite.fromSeat}`,
  );
  return null;
}

function endWhisper(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'whisper.end' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  const whisper = state.whispers.find(
    (item) => item.id === command.payload.whisperId && item.closedAt === null,
  );
  if (!whisper) return fail('WHISPER_UNAVAILABLE', '耳语已结束');
  const me = seatOf(state, ctx.userId);
  const st = isStoryteller(state, ctx);
  if (!st && me?.index !== whisper.a && me?.index !== whisper.b) {
    return fail('AUTH_FORBIDDEN', '只有参与者或说书人可以结束耳语');
  }
  whisper.closedAt = ctx.now;
  whisper.closedBy = st ? 'st' : 'player';
  const visible = whisperVisibility(state, whisper);
  emit(
    'WhisperClosed',
    {
      whisperId: whisper.id,
      a: whisper.a,
      b: whisper.b,
      closedBy: whisper.closedBy,
      closedSeat: me?.index ?? null,
    },
    visible,
  );
  if (visible === 'public') {
    pushSystemChat(
      state,
      whisper,
      'closed',
      `${whisper.a} 号与 ${whisper.b} 号的私聊结束`,
      ctx.now,
      emit,
    );
  }
  return null;
}

function setTimer(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'timer.set' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以设置计时器');
  if (state.phase === 'lobby' || state.phase === 'setup' || state.phase === 'ended') {
    return fail('PHASE_NOT_ALLOWED', '当前阶段不能计时');
  }
  const endsAt = ctx.now + command.payload.seconds * 1000;
  state.timer = { kind: command.payload.kind, endsAt };
  emit('TimerSet', { kind: state.timer.kind, endsAt }, 'public');
  return null;
}

function clearTimer(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以清除计时器');
  if (!state.timer) return fail('PHASE_NOT_ALLOWED', '当前没有计时器');
  state.timer = null;
  emit('TimerCleared', { reason: 'manual' }, 'public');
  return null;
}

function takeSeat(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'seat.take' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (state.phase !== 'lobby') return fail('PHASE_NOT_ALLOWED', '开局后不能换座');
  if (isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '说书人不占座位');
  if (seatOf(state, ctx.userId)) return fail('SEAT_TAKEN', '你已经在座位上了');
  const seat = state.seats.find((item) => item.index === command.payload.seat);
  if (!seat) return fail('SEAT_INVALID', '座位不存在');
  if (seat.index > state.settings.maxPlayers) return fail('SEAT_INVALID', '该座位超出人数上限');
  if (seat.userId) return fail('SEAT_TAKEN', '该座位已被占用');
  if (state.seats.filter((item) => item.userId !== null).length >= state.settings.maxPlayers) {
    return fail('ROOM_FULL', '房间已满');
  }
  if (!ctx.nickname.trim()) return fail('INVALID_COMMAND', '请先设置昵称');
  seat.userId = ctx.userId;
  seat.nickname = ctx.nickname.trim();
  emit('SeatTaken', { seat: seat.index, nickname: seat.nickname }, 'public');
  return null;
}

function leaveSeat(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  if (state.phase !== 'lobby') return fail('PHASE_NOT_ALLOWED', '开局后不能离座');
  const seat = seatOf(state, ctx.userId);
  if (!seat) return fail('NOT_SEATED', '你还没有座位');
  seat.userId = null;
  seat.nickname = null;
  emit('SeatLeft', { seat: seat.index }, 'public');
  return null;
}

/**
 * 测试机器人座位（§2.16）：只允许说书人在测试局大厅里补/撤。
 * 机器人走 `SeatTaken` 事件，和真人就座同一条路径，回放/复盘不需要额外分支。
 */
function addBotSeat(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'test.bot.add' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以添加机器人');
  if (!state.isTest) return fail('NOT_TEST_GAME', '只有测试房间可以添加机器人');
  if (state.phase !== 'lobby') return fail('PHASE_NOT_ALLOWED', '发牌后不能再添加机器人');
  const target =
    command.payload.seat === undefined
      ? state.seats.find((seat) => seat.userId === null)
      : state.seats.find((seat) => seat.index === command.payload.seat);
  if (!target) return fail('SEAT_INVALID', '没有空座位了');
  if (target.index > state.settings.maxPlayers) return fail('SEAT_INVALID', '该座位超出人数上限');
  if (target.userId) return fail('SEAT_TAKEN', '该座位已被占用');
  if (state.seats.filter((seat) => seat.userId !== null).length >= state.settings.maxPlayers) {
    return fail('ROOM_FULL', '房间已满');
  }
  target.userId = `bot:${ctx.ids()}`;
  target.nickname = `机器人${target.index}`;
  target.isBot = true;
  emit('SeatTaken', { seat: target.index, nickname: target.nickname, isBot: true }, 'public');
  return null;
}

function removeBotSeat(
  state: GameTruth,
  command: Extract<ParsedCommand, { type: 'test.bot.remove' }>,
  ctx: ActorContext,
  emit: Emit,
): EngineError | null {
  if (!isStoryteller(state, ctx)) return fail('AUTH_FORBIDDEN', '只有说书人可以移除机器人');
  if (!state.isTest) return fail('NOT_TEST_GAME', '只有测试房间有机器人');
  if (state.phase !== 'lobby') return fail('PHASE_NOT_ALLOWED', '发牌后不能再移除机器人');
  const seat = state.seats.find((item) => item.index === command.payload.seat);
  if (!seat) return fail('SEAT_INVALID', '座位不存在');
  if (!seat.isBot) return fail('SEAT_INVALID', '该座位不是机器人');
  seat.userId = null;
  seat.nickname = null;
  seat.isBot = false;
  emit('SeatLeft', { seat: seat.index }, 'public');
  return null;
}

function acknowledgeRole(state: GameTruth, ctx: ActorContext, emit: Emit): EngineError | null {
  const seat = seatOf(state, ctx.userId);
  if (!seat) return fail('NOT_SEATED', '未就座玩家没有角色');
  if (!seat.shownRoleId) return fail('ROLE_NOT_DEALT', '还没有发牌');
  emit('RoleAcked', { seat: seat.index }, 'st');
  return null;
}

/** 命令 → 校验 → 纯函数状态变更 → 事件。失败时不产生任何事件。 */
export function apply(truth: GameTruth, command: ParsedCommand, ctx: ActorContext): EngineResult {
  if (truth.phase === 'ended') {
    return {
      ok: false,
      error:
        command.type === 'game.end'
          ? fail('GAME_ALREADY_ENDED', '对局已经结束')
          : fail('GAME_ENDED', '对局已结束，只能查看'),
    };
  }

  // §2.5.2：先授权再投影。旁观者（含说书人视野旁观）只能就座与聊天，
  // 其余对局命令一律拒绝，与视野设置无关；聊天频道仍由 planChannels 判定。
  if (ctx.viewer.kind === 'spectator' && !SPECTATOR_COMMANDS.has(command.type)) {
    return { ok: false, error: fail('AUTH_FORBIDDEN', '旁观者不能执行对局操作，请先就座') };
  }

  const state = structuredClone(truth);
  sweepWhispers(state, ctx.now);
  const events: GameEvent[] = [];
  const emit = createEmitter(state, events, ctx);

  let error: EngineError | null;
  switch (command.type) {
    case 'game.create':
      error = fail('INVALID_COMMAND', '对局已创建');
      break;
    case 'seat.take':
      error = takeSeat(state, command, ctx, emit);
      break;
    case 'seat.leave':
      error = leaveSeat(state, ctx, emit);
      break;
    case 'role.ack':
      error = acknowledgeRole(state, ctx, emit);
      break;
    case 'game.deal':
      error = dealRoles(state, command, ctx, emit);
      break;
    case 'night.next':
      error = advanceNight(state, command, ctx, emit);
      break;
    case 'phase.advance':
      error = advancePhase(state, ctx, emit);
      break;
    case 'game.end':
      error = endGame(state, ctx, emit);
      break;
    case 'nomination.make':
      error = makeNomination(state, command, ctx, emit);
      break;
    case 'vote.cast':
      error = castVote(state, command, ctx, emit);
      break;
    case 'vote.resolve':
      error = resolveVote(state, ctx, emit);
      break;
    case 'chat.send':
      error = sendChat(state, command, ctx, emit);
      break;
    case 'whisper.invite':
      error = inviteWhisper(state, command, ctx, emit);
      break;
    case 'whisper.accept':
      error = acceptWhisper(state, command, ctx, emit);
      break;
    case 'whisper.decline':
      error = declineWhisper(state, command, ctx, emit);
      break;
    case 'whisper.end':
      error = endWhisper(state, command, ctx, emit);
      break;
    case 'st.token.add':
      error = addToken(state, command, ctx, emit);
      break;
    case 'game.settings.update':
      error = updateSettings(state, command, ctx, emit);
      break;
    case 'timer.set':
      error = setTimer(state, command, ctx, emit);
      break;
    case 'test.bot.add':
      error = addBotSeat(state, command, ctx, emit);
      break;
    case 'test.bot.remove':
      error = removeBotSeat(state, command, ctx, emit);
      break;
    case 'timer.clear':
      error = clearTimer(state, ctx, emit);
      break;
  }

  if (error) return { ok: false, error };
  return { ok: true, state, events };
}
