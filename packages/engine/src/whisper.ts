import { seatsVisibility, type ChannelId, type GameTruth, type Whisper } from '@botc/contracts';
import type { Emit } from './state';

export const WHISPER_INVITE_TTL_MS = 30_000;
export const WHISPER_DECLINE_COOLDOWN_MS = 30_000;
export const WHISPER_INVITE_WINDOW_MS = 60_000;
export const WHISPER_INVITE_LIMIT = 3;

const PUBLIC_CHANNEL: ChannelId = { kind: 'group', id: 'public' };

/**
 * 耳语事件的收件人：`public` 模式全员（关系公开），`hidden` 模式只给双方 + 说书人。
 * 内容永远走 `dm:*` 频道，不随关系事件扩散（§2.6 双通道）。
 */
export function whisperVisibility(truth: GameTruth, whisper: Pick<Whisper, 'a' | 'b'>) {
  return truth.settings.whisperVisibility === 'public'
    ? 'public'
    : seatsVisibility([whisper.a, whisper.b]);
}

/**
 * 公共频道里的耳语系统消息。`hidden` 模式下调用方必须跳过——否则就等于公开关系。
 * id 由耳语 id 派生，回放与重复写入都保持幂等。
 */
export function pushSystemChat(
  state: GameTruth,
  whisper: Pick<Whisper, 'id' | 'a' | 'b'>,
  phase: 'open' | 'closed',
  text: string,
  now: number,
  emit: Emit,
): void {
  const message = {
    id: `sys-${whisper.id}-${phase}`,
    channel: 'public',
    senderSeat: null,
    text,
    at: now,
    system: true,
  };
  state.chats.push(message);
  emit(
    'ChatMessageSent',
    {
      messageId: message.id,
      channel: PUBLIC_CHANNEL,
      senderSeat: null,
      text,
      system: true,
    },
    'public',
  );
}

/** 阶段切换时自动结束耳语的阶段（§1.5：进入投票、黄昏、夜晚）。 */
export const WHISPER_CLOSING_PHASES = new Set(['voting', 'execution', 'night', 'dawn', 'ended']);

/** 清理过期邀请、过期冷却与限频窗口。任何命令进入 apply 前都会执行一次。 */
export function sweepWhispers(state: GameTruth, now: number): void {
  state.whisperInvites = state.whisperInvites.filter((invite) => invite.expiresAt > now);
  state.whisperCooldowns = state.whisperCooldowns.filter((item) => item.until > now);
  state.whisperInviteLog = state.whisperInviteLog.filter(
    (item) => item.at > now - WHISPER_INVITE_WINDOW_MS,
  );
}

export function activeWhisperFor(state: GameTruth, seat: number): Whisper | null {
  return state.whispers.find((w) => w.closedAt === null && (w.a === seat || w.b === seat)) ?? null;
}

export function pendingInviteFor(state: GameTruth, seat: number) {
  return (
    state.whisperInvites.find((invite) => invite.fromSeat === seat || invite.toSeat === seat) ??
    null
  );
}

/** 结束全部进行中的耳语。`closedBy=phase` 用于阶段切换，说书人强制结束用 `st`。 */
export function closeWhispers(
  state: GameTruth,
  now: number,
  closedBy: 'st' | 'phase' | 'player',
  closedSeat: number | null,
  emit: Emit,
): void {
  for (const whisper of state.whispers) {
    if (whisper.closedAt !== null) continue;
    whisper.closedAt = now;
    whisper.closedBy = closedBy;
    const visible = whisperVisibility(state, whisper);
    emit(
      'WhisperClosed',
      {
        whisperId: whisper.id,
        a: whisper.a,
        b: whisper.b,
        closedBy,
        closedSeat,
      },
      visible,
    );
    if (visible === 'public') {
      pushSystemChat(
        state,
        whisper,
        'closed',
        `${whisper.a} 号与 ${whisper.b} 号的私聊结束`,
        now,
        emit,
      );
    }
  }
}
