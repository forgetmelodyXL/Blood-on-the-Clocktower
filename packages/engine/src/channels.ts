import {
  SPECTATOR_SEAT,
  channelIdKey,
  type ChannelId,
  type ChannelPlan,
  type GameTruth,
} from '@botc/contracts';
import { activeWhisperFor } from './whisper';

export type ViewerKind = 'player' | 'st' | 'spectator';

/**
 * 频道计划（§2.10）。唯一的权限判定入口：
 * - 参与者只看 `(phase, seat, role/alignment)`，**刻意不读 `alive`**（死亡不改变通讯权限）；
 * - `voice` 本期恒为 `null`，字段即 R2 挂载位。
 */
export function planChannels(truth: GameTruth, seat: number, viewerKind?: ViewerKind): ChannelPlan {
  const kind: ViewerKind = viewerKind ?? (seat === SPECTATOR_SEAT ? 'spectator' : 'player');
  const me = kind === 'player' ? (truth.seats.find((s) => s.index === seat) ?? null) : null;
  const phase = truth.phase;
  const text: ChannelPlan['text'] = [];
  const seen = new Set<string>();

  const add = (channel: ChannelId, canWrite: boolean) => {
    const key = channelIdKey(channel);
    if (seen.has(key)) return;
    seen.add(key);
    text.push({ channel, canWrite });
  };

  const group = (id: Exclude<ChannelId, { kind: 'dm' }>['id']): ChannelId => ({
    kind: 'group',
    id,
  });

  if (phase !== 'lobby' && phase !== 'setup') {
    const nightLocked = phase === 'night' && truth.settings.publicChatLockedAtNight;
    // 公共频道：夜间对玩家只读（不踢出，历史与滚动仍可读），说书人任何时候可写。
    add(group('public'), kind === 'st' || (!nightLocked && kind === 'player'));
  } else {
    // 等待厅公聊：玩家 / 说书人 / 旁观者都可读可写（发牌后由 `PublicChatCleared` 清空）。
    add(group('public'), true);
  }

  // 公告：所有人可读、只有说书人可写；旁观者也读得到，避免"公告只在魔典里"。
  add(group('st-announce'), kind === 'st');

  if (kind === 'spectator') {
    add(group('spectator'), true);
  }

  if (kind === 'st') {
    for (const s of truth.seats) {
      if (s.userId)
        add({ kind: 'dm', a: { kind: 'st' }, b: { kind: 'seat', index: s.index } }, true);
    }
    if (phase === 'night') add(group('evil'), false);
  } else if (kind === 'player' && me?.userId) {
    // 私聊进行中仍可读与说书人的历史，但不能写：玩家单槽，先退出当前私聊（§17.3、D40）。
    add(
      { kind: 'dm', a: { kind: 'st' }, b: { kind: 'seat', index: seat } },
      activeWhisperFor(truth, seat) === null,
    );
    if (phase === 'night' && me.alignment === 'evil') add(group('evil'), true);
    const active = truth.whispers
      .filter((w) => w.closedAt === null && (w.a === seat || w.b === seat))
      .sort((x, y) => x.id.localeCompare(y.id));
    for (const w of active) {
      const other = w.a === seat ? w.b : w.a;
      add(
        {
          kind: 'dm',
          a: { kind: 'seat', index: seat },
          b: { kind: 'seat', index: other },
        },
        true,
      );
    }
  }

  const canOpenWhisper =
    kind === 'player' &&
    Boolean(me?.userId) &&
    truth.settings.playerWhisperEnabled &&
    (phase === 'day' || phase === 'nomination');

  return { text, canOpenWhisper, voice: null };
}
