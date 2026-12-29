import {
  FORBIDDEN_PLAYER_KEYS,
  type ChatMessage,
  type GameEvent,
  type GameReview,
  type GameTruth,
  type ReviewEntry,
  type ReviewSeat,
} from '@botc/contracts';
import { roleCardOf } from './project';
import type { ScriptRules } from './types';

/** 脱敏深拷贝：非 ST 可见的公开事件也不允许携带 ST 专属键（防御性）。 */
function sanitize(payload: unknown): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(payload)) as unknown;
  const strip = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(strip);
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if ((FORBIDDEN_PLAYER_KEYS as readonly string[]).includes(key)) {
          delete (node as Record<string, unknown>)[key];
          continue;
        }
        strip(value);
      }
    }
  };
  strip(clone);
  return clone as Record<string, unknown>;
}

/**
 * 聊天记录脱敏（§1.4 表 + M6）。默认口径：
 * - `public` / `st-announce` 正文可见；
 * - `evil` 与所有 `dm:*` 只保留"某时发生过一条"，正文与发言座位都不给；
 * - `hidden` 模式下定向频道折叠成 `dm`，否则 `dm:3:7` 直接暴露耳语关系；
 * - 说书人私聊（`dm:st:*`）任何模式都折叠，因为它本身不是公开信息。
 */
function reviewChat(truth: GameTruth, options: { reveal: boolean }): GameReview['chat'] {
  const hidden = truth.settings.whisperVisibility === 'hidden';
  return [...truth.chats]
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    .map((message: ChatMessage) => {
      const system = message.system === true;
      if (options.reveal) {
        return {
          at: message.at,
          channel: message.channel,
          senderSeat: message.senderSeat,
          system,
          masked: false,
          text: message.text,
        };
      }
      const publicReadable = message.channel === 'public' || message.channel === 'st-announce';
      if (publicReadable) {
        return {
          at: message.at,
          channel: message.channel,
          senderSeat: message.senderSeat,
          system,
          masked: false,
          text: message.text,
        };
      }
      const direct = message.channel.startsWith('dm:');
      const foldChannel =
        direct && (hidden || message.channel.startsWith('dm:st:')) ? 'dm' : message.channel;
      return {
        at: message.at,
        channel: foldChannel,
        senderSeat: null,
        system,
        masked: true,
        text: null,
      };
    });
}

function seatIndexByUser(truth: GameTruth): Map<string, number | null> {
  const map = new Map<string, number | null>();
  map.set(truth.stUserId, null);
  for (const seat of truth.seats) {
    if (seat.userId) map.set(seat.userId, seat.index);
  }
  return map;
}

/**
 * 复盘导出（M5）。默认脱敏：座位不带真实/所见角色与阵营，非 public 事件只保留
 * "某时发生过某事件"；`reveal` 只允许说书人显式开启（由 API 校验身份）。
 */
export function buildReview(
  truth: GameTruth,
  script: ScriptRules,
  events: GameEvent[],
  options: { reveal: boolean },
): GameReview {
  const seats: ReviewSeat[] = truth.seats.map((seat) => {
    const base: ReviewSeat = {
      index: seat.index,
      nickname: seat.nickname,
      alive: seat.alive,
      ghostVoteUsed: seat.ghostVoteUsed,
    };
    if (!options.reveal) return base;
    return {
      ...base,
      trueRole: roleCardOf(script, seat.trueRoleId),
      shownRole: roleCardOf(script, seat.shownRoleId),
      alignment: seat.alignment,
    };
  });

  const actors = seatIndexByUser(truth);
  const entries: ReviewEntry[] = [...events]
    .sort((a, b) => a.seq - b.seq)
    .map((event) => {
      const visible = options.reveal || event.visibility === 'public';
      return {
        seq: event.seq,
        at: event.at,
        type: event.type,
        visibility: event.visibility,
        actorSeat: event.actorUserId === null ? null : (actors.get(event.actorUserId) ?? null),
        masked: !visible,
        // reveal 给完整载荷；脱敏导出连公开事件也过一遍白名单扫描（防御性）。
        payload: visible
          ? options.reveal
            ? (JSON.parse(JSON.stringify(event.payload)) as Record<string, unknown>)
            : sanitize(event.payload)
          : {},
      };
    });

  return {
    gameId: truth.id,
    roomCode: truth.roomCode,
    scriptId: script.id,
    scriptName: script.name,
    day: truth.day,
    phase: truth.phase,
    winner: truth.winner ? { ...truth.winner } : null,
    reveal: options.reveal,
    seats,
    entries,
    chat: reviewChat(truth, options),
  };
}
