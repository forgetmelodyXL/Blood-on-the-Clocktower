import {
  FORBIDDEN_PLAYER_KEYS,
  channelIdKey,
  officialRatio,
  type ChannelId,
  type ChannelView,
  type CompositionEntry,
  type GameTruth,
  type GameView,
  type MeView,
  type NominationView,
  type RoleCard,
  type ScriptInfo,
  type VotingView,
  type WhisperView,
  type Viewer,
} from '@botc/contracts';
import { planChannels } from './channels';
import type { ScriptRoleRule, ScriptRules } from './types';
import { activeWhisperFor } from './whisper';

export interface ProjectContext {
  /** 服务端时间；快照里的 `serverNow` 用它，客户端据此校准倒计时。 */
  now: number;
  script: ScriptRules;
  /** 内存 presence（不落库、不写事件）；缺省按离线处理。 */
  connected?: (seat: number) => boolean;
  /** 房间是否设置了口令（§2.17.4）：只下发布尔，哈希永远不投影。 */
  hasPassword?: boolean;
}

/** 官方 5~15 人配比表见 `composition.ts`；这里只负责转成投影用的行。 */
function teamCounts(
  townsfolk: number,
  outsider: number,
  minion: number,
  demon: number,
): CompositionEntry[] {
  return [
    { team: 'townsfolk', count: townsfolk },
    { team: 'outsider', count: outsider },
    { team: 'minion', count: minion },
    { team: 'demon', count: demon },
  ];
}

/** 按官方公式派生某一人数的配比；人数超出 5~15 返回空数组。 */
export function deriveComposition(players: number): CompositionEntry[] {
  const ratio = officialRatio(players);
  return ratio ? teamCounts(ratio.townsfolk, ratio.outsider, ratio.minion, ratio.demon) : [];
}

/**
 * 当前人数的配比：优先取剧本 `setupTable`，缺失时按官方公式派生。
 * `compositionSource` 是整份剧本一个值，不是逐行字段（v1.12）。
 */
export function scriptInfo(rules: ScriptRules, players: number): ScriptInfo {
  const fromScript = rules.setupRatios.length > 0;
  const row = rules.setupRatios.find((item) => item.players === players);
  const composition = row
    ? teamCounts(row.townsfolk, row.outsider, row.minion, row.demon)
    : deriveComposition(players);
  return {
    id: rules.id,
    name: rules.name,
    isCustom: rules.isCustom,
    roleCount: rules.roles.length,
    compositionSource: fromScript && row ? 'script' : 'derived',
    composition,
  };
}

export function roleCardOf(rules: ScriptRules, roleId: string | null): RoleCard | null {
  if (!roleId) return null;
  const rule: ScriptRoleRule | undefined = rules.roles.find((role) => role.id === roleId);
  if (!rule) return null;
  return {
    id: rule.id,
    nameZh: rule.nameZh,
    team: rule.team,
    abilityText: rule.abilityText,
  };
}

function nominationViews(truth: GameTruth): NominationView[] {
  return truth.nominations.map((nomination) => ({
    id: nomination.id,
    day: nomination.day,
    nominatorSeat: nomination.nominatorSeat,
    nomineeSeat: nomination.nomineeSeat,
    kind: nomination.kind,
    result: nomination.result,
    votes: nomination.votes.map((vote) => ({ ...vote })),
  }));
}

/** 存活且已就座的座位数（空座没有票权）。 */
function aliveSeated(truth: GameTruth) {
  return truth.seats.filter((seat) => seat.userId !== null && seat.alive);
}

/** 阈值由服务端算（存活数 ÷ 2 向下取整 + 1），前端不得自行推导（§2.5.1）。 */
function votingOf(truth: GameTruth): VotingView | null {
  if (truth.phase !== 'voting') return null;
  const nomination = [...truth.nominations].reverse().find((item) => item.result === 'pending');
  if (!nomination) return null;
  const alive = aliveSeated(truth);
  const votes = nomination.votes.map((vote) => ({ seat: vote.seat, kind: vote.kind }));
  const voted = new Set(votes.map((vote) => vote.seat));
  return {
    id: nomination.id,
    threshold: Math.floor(alive.length / 2) + 1,
    votes,
    pendingSeats: alive
      .map((seat) => seat.index)
      .filter((index) => !voted.has(index))
      .sort((a, b) => a - b),
  };
}

/**
 * 耳语关系是投影字段，不是事件累积（§2.5）：public 给全部进行中的耳语，
 * hidden 只给"收件人本人参与的"，说书人永远全量，第三方得到空数组。
 */
function visibleWhispers(truth: GameTruth, viewer: Viewer): WhisperView[] {
  const active = truth.whispers.filter((whisper) => whisper.closedAt === null);
  const visible =
    viewer.kind === 'st' || truth.settings.whisperVisibility === 'public'
      ? active
      : viewer.kind === 'player'
        ? active.filter((whisper) => whisper.a === viewer.seat || whisper.b === viewer.seat)
        : [];
  return visible
    .map(({ id, a, b, startedAt }) => ({ id, a, b, startedAt }))
    .sort((x, y) => x.id.localeCompare(y.id));
}

const GROUP_LABELS: Record<string, string> = {
  public: '公共频道',
  'st-announce': '说书人公告',
  evil: '邪恶密谈',
  spectator: '旁观频道',
};

function channelLabel(channel: ChannelId, viewer: Viewer): string {
  if (channel.kind === 'group') return GROUP_LABELS[channel.id] ?? channel.id;
  const parties = [channel.a, channel.b];
  const st = parties.find((party) => party.kind === 'st');
  if (st) {
    const other = parties.find((party) => party.kind === 'seat');
    if (viewer.kind === 'st') {
      return other && other.kind === 'seat' ? `与 ${other.index} 号私聊` : '说书人私聊';
    }
    return '与说书人私聊';
  }
  const seats = parties.flatMap((party) => (party.kind === 'seat' ? [party.index] : []));
  const other = viewer.kind === 'player' ? seats.find((index) => index !== viewer.seat) : undefined;
  return other ? `耳语：${other} 号` : '玩家耳语';
}

/** 频道渲染子集：只给 id / 类型 / 显示名 / 可写 / 锁定原因，**不下发 `voice`**。 */
function renderChannels(
  truth: GameTruth,
  viewer: Viewer,
  plan: ReturnType<typeof planChannels>,
): ChannelView[] {
  return plan.text.map(({ channel, canWrite }) => {
    const view: ChannelView = {
      id: channelIdKey(channel),
      kind: channel.kind === 'group' ? 'group' : 'direct',
      label: channelLabel(channel, viewer),
      canWrite,
    };
    if (!canWrite) {
      if (channel.kind === 'group' && channel.id === 'public' && truth.phase === 'night') {
        view.lockedReason = 'night';
      } else if (
        channel.kind === 'dm' &&
        viewer.kind === 'player' &&
        activeWhisperFor(truth, viewer.seat)
      ) {
        view.lockedReason = 'whisper';
      } else {
        view.lockedReason = 'closed';
      }
    }
    return view;
  });
}

/** 只读系统提示，全部由公开状态派生，不含任何隐藏信息。 */
function noticesFor(truth: GameTruth, viewer: Viewer, meAlive: boolean): string[] {
  const list: string[] = [];
  if (truth.phase === 'night' && truth.settings.publicChatLockedAtNight) {
    list.push('夜间公共频道已锁定，只能与说书人私聊');
  }
  if (
    truth.settings.whisperVisibility === 'hidden' &&
    truth.phase !== 'lobby' &&
    truth.phase !== 'setup'
  ) {
    list.push('本局耳语关系已隐藏，只有参与者与说书人可见');
  }
  if (viewer.kind === 'player' && !meAlive && (truth.phase === 'day' || truth.phase === 'voting')) {
    list.push('你已死亡：仍可发言，并保留一次亡灵票');
  }
  const execution = truth.executions.find((item) => item.day === truth.day);
  if (execution) {
    if (execution.seat !== null) list.push(`${execution.seat} 号已被处决`);
    else list.push(execution.reason === 'tie' ? '平票，今日无人被处决' : '今日无人被处决');
  }
  return list;
}

function canActFor(
  truth: GameTruth,
  seatIndex: number | null,
  plan: ReturnType<typeof planChannels>,
  voting: VotingView | null,
): MeView['canAct'] {
  const seat = seatIndex === null ? null : truth.seats.find((item) => item.index === seatIndex);
  if (!seat) return { nominate: false, vote: false, whisper: false };
  const nominationPhase = truth.phase === 'day' || truth.phase === 'nomination';
  const nominate = seat.alive && nominationPhase && !seat.hasNominatedToday;
  const voted = voting?.votes.some((vote) => vote.seat === seat.index) ?? true;
  const vote = truth.phase === 'voting' && !voted && (seat.alive || !seat.ghostVoteUsed);
  return { nominate, vote, whisper: plan.canOpenWhisper };
}

/** 与我有关的待响应邀请（含我发出的，用于"等待对方接受"提示）。 */
function invitesFor(truth: GameTruth, seat: number | null): MeView['invites'] {
  if (seat === null) return [];
  return truth.whisperInvites
    .filter((invite) => invite.fromSeat === seat || invite.toSeat === seat)
    .map(({ id, fromSeat, toSeat, expiresAt }) => ({ id, fromSeat, toSeat, expiresAt }))
    .sort((a, b) => a.expiresAt - b.expiresAt);
}

function activeWhisperId(truth: GameTruth, seat: number | null): string | null {
  if (seat === null) return null;
  return (
    truth.whispers.find(
      (whisper) => whisper.closedAt === null && (whisper.a === seat || whisper.b === seat),
    )?.id ?? null
  );
}

function meView(
  truth: GameTruth,
  viewer: Viewer,
  ctx: ProjectContext,
  plan: ReturnType<typeof planChannels>,
  voting: VotingView | null,
): MeView {
  if (viewer.kind === 'player') {
    const seat = truth.seats.find((item) => item.index === viewer.seat);
    if (!seat) throw new Error(`project: viewer seat ${viewer.seat} 不存在`);
    return {
      seat: seat.index,
      view: 'player',
      alive: seat.alive,
      shownRole: roleCardOf(ctx.script, seat.shownRoleId),
      ghostVoteUsed: seat.ghostVoteUsed,
      canAct: canActFor(truth, seat.index, plan, voting),
      invites: invitesFor(truth, seat.index),
      whisperId: activeWhisperId(truth, seat.index),
    };
  }
  return {
    seat: null,
    view: viewer.kind,
    alive: false,
    shownRole: null,
    ghostVoteUsed: false,
    canAct: { nominate: false, vote: false, whisper: false },
    invites: [],
    whisperId: null,
  };
}

function baseSeat(truth: GameTruth, seatIndex: number, ctx: ProjectContext) {
  const seat = truth.seats.find((item) => item.index === seatIndex);
  if (!seat) throw new Error(`project: seat ${seatIndex} 不存在`);
  return {
    index: seat.index,
    nickname: seat.nickname,
    alive: seat.alive,
    ghostVoteUsed: seat.ghostVoteUsed,
    nominatedToday: seat.nominatedToday,
    hasNominatedToday: seat.hasNominatedToday,
    isBot: seat.isBot,
    connected: ctx.connected?.(seat.index) ?? false,
  };
}

/** ST 形座位（含真值）：说书人视图与"说书人视野旁观"共用同一份字段白名单。 */
function stSeatViews(truth: GameTruth, ctx: ProjectContext) {
  return truth.seats.map((seat) => ({
    ...baseSeat(truth, seat.index, ctx),
    trueRole: roleCardOf(ctx.script, seat.trueRoleId),
    shownRole: roleCardOf(ctx.script, seat.shownRoleId),
    alignment: seat.alignment,
    tokens: seat.tokens.map((token) => ({ ...token })),
  }));
}

/**
 * 单收件人投影（§2.5 / I1）。任何下发负载都必须经过这里；
 * 玩家视图的座位对象不含 `trueRole` / `tokens`，从类型上就取不到（I2）。
 */
export function project(truth: GameTruth, viewer: Viewer, ctx: ProjectContext): GameView {
  if (viewer.kind === 'player' && !truth.seats.some((seat) => seat.index === viewer.seat)) {
    throw new Error(`project: viewer seat ${viewer.seat} 不存在`);
  }
  const plan = planChannels(truth, viewer.kind === 'player' ? viewer.seat : 0, viewer.kind);
  const voting = votingOf(truth);
  const me = meView(truth, viewer, ctx, plan, voting);
  const seated = truth.seats.filter((seat) => seat.userId !== null).length;
  const maxPlayers = truth.settings.maxPlayers;
  // 人数上限之外的座位不进入投影：客户端环上只出现 5–15 个可用座位。
  const visibleSeats = truth.seats.filter((seat) => seat.index <= maxPlayers);
  const base = {
    gameId: truth.id,
    roomCode: truth.roomCode,
    seq: truth.seq,
    serverNow: ctx.now,
    phase: truth.phase,
    day: truth.day,
    settings: { ...truth.settings },
    winner: truth.winner ? { ...truth.winner } : null,
    nominations: nominationViews(truth),
    voting,
    whispers: visibleWhispers(truth, viewer),
    channels: renderChannels(truth, viewer, plan),
    chatClearedAt: truth.publicChatClearedAt,
    timer: truth.timer ? { ...truth.timer } : null,
    script: scriptInfo(ctx.script, seated),
    notices: noticesFor(truth, viewer, me.alive),
    room: {
      isTest: truth.isTest,
      maxPlayers,
      seated,
      hasPassword: ctx.hasPassword === true,
      spectatorVision: truth.settings.spectatorVision,
    },
  };

  if (viewer.kind === 'st') {
    return {
      ...base,
      me: { ...me, view: 'st' },
      seats: stSeatViews(truth, ctx).filter((seat) => seat.index <= maxPlayers),
      nightQueue: truth.nightQueue.map((step) => ({ ...step })),
      nightLog: truth.nightLog.map((entry) => ({ ...entry })),
    };
  }

  if (viewer.kind === 'player') {
    return {
      ...base,
      me: { ...me, view: 'player', seat: viewer.seat },
      seats: visibleSeats.map((seat) => ({
        ...baseSeat(truth, seat.index, ctx),
        isSelf: seat.index === viewer.seat,
      })),
    };
  }

  // 旁观者两档视野（§2.5.2）：只扩投影分支，绝不构造 ST Viewer / 提升权限。
  if (truth.settings.spectatorVision === 'storyteller') {
    return {
      ...base,
      me: { ...me, view: 'spectator' },
      seats: stSeatViews(truth, ctx).filter((seat) => seat.index <= maxPlayers),
      nightQueue: truth.nightQueue.map((step) => ({ ...step })),
      nightLog: truth.nightLog.map((entry) => ({ ...entry })),
    };
  }

  return {
    ...base,
    me: { ...me, view: 'spectator' },
    seats: visibleSeats.map((seat) => ({ ...baseSeat(truth, seat.index, ctx) })),
  };
}

/** 开发/测试环境深扫：玩家负载出现 ST 专属键名即抛错（§2.5）。 */
export function assertProjectionSafe(view: GameView): void {
  if (view.me.view === 'st') return;
  // "说书人视野"旁观按房间设置下发 ST 形字段；其余收件人一律深扫。
  if (view.me.view === 'spectator' && view.room.spectatorVision === 'storyteller') return;
  const serialized = JSON.parse(JSON.stringify(view)) as unknown;
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if ((FORBIDDEN_PLAYER_KEYS as readonly string[]).includes(key)) {
          throw new Error(`投影泄漏：${path}.${key}`);
        }
        walk(value, `${path}.${key}`);
      }
    }
  };
  walk(serialized, 'view');
}
