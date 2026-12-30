/**
 * 统一错误码（§2.6）。所有命令 ack 与 HTTP 错误共用这一份枚举，前端按 code 映射文案，
 * `message` 只作兜底。任何会暴露"阶段/权限/设置状态"的差异都必须收敛到同一个码，
 * 尤其是 `SETTINGS_LOCKED`（D19：非房主 / 阶段不对 / 已锁定共用）与 `WHISPER_UNAVAILABLE`
 * （D40：hidden 模式下 `PEER_BUSY` / 被拒 / 离线同码，`SELF_BUSY` 仍保留独立码）。
 */
export const ERROR_CODES = [
  'AUTH_REQUIRED',
  'AUTH_FORBIDDEN',
  'GAME_NOT_FOUND',
  'GAME_ENDED',
  'GAME_ALREADY_ENDED',
  'PHASE_NOT_ALLOWED',
  'SETTINGS_LOCKED',
  'SCRIPT_LOCKED',
  'SEAT_INVALID',
  'SEAT_TAKEN',
  'NOT_SEATED',
  'ROLE_NOT_DEALT',
  'NOMINATION_NOT_ALLOWED',
  'VOTE_NOT_ALLOWED',
  // D40：发起方自己占线保留独立码（不泄漏他人信息），接受时任一方的占线统一为 PEER_BUSY。
  'WHISPER_SELF_BUSY',
  'WHISPER_PEER_BUSY',
  'WHISPER_UNAVAILABLE',
  'WHISPER_COOLDOWN',
  'WHISPER_RATE_LIMITED',
  'CHANNEL_CLOSED',
  'RATE_LIMITED',
  'CONFLICT_REVISION',
  'INVALID_COMMAND',
  'STORAGE_ERROR',
  // 账号与认证（§2.15.10）。刻意不设 ACCOUNT_LOCKED / USER_NOT_FOUND：
  // 这两个码本身就是账号存在性泄漏。
  'INVALID_CREDENTIALS',
  'NICKNAME_TAKEN',
  'EMAIL_TAKEN',
  'WEAK_PASSWORD',
  'RECOVERY_CODE_INVALID',
  /** 请求体带了没有写入口的字段（如 `PATCH /api/me/profile` 的 email）。 */
  'UNKNOWN_FIELD',
  // 测试机器人（§2.16.2）。
  'BOTS_DISABLED',
  'NOT_TEST_GAME',
  // 大厅与房间准入（§2.17）：密码两码分明，房间存在性不做混淆。
  'ROOM_NOT_FOUND',
  'ROOM_PASSWORD_REQUIRED',
  'ROOM_PASSWORD_INVALID',
  'ROOM_IN_PROGRESS',
  'ROOM_FULL',
  'MAX_PLAYERS_BELOW_SEATED',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** 错误码 → HTTP 状态码；命令 ack 与 REST 同源，避免两处各写一遍映射。 */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  AUTH_REQUIRED: 401,
  AUTH_FORBIDDEN: 403,
  GAME_NOT_FOUND: 404,
  GAME_ENDED: 409,
  GAME_ALREADY_ENDED: 409,
  PHASE_NOT_ALLOWED: 409,
  SETTINGS_LOCKED: 409,
  SCRIPT_LOCKED: 409,
  SEAT_INVALID: 409,
  SEAT_TAKEN: 409,
  NOT_SEATED: 409,
  ROLE_NOT_DEALT: 409,
  NOMINATION_NOT_ALLOWED: 409,
  VOTE_NOT_ALLOWED: 409,
  WHISPER_SELF_BUSY: 409,
  WHISPER_PEER_BUSY: 409,
  WHISPER_UNAVAILABLE: 409,
  WHISPER_COOLDOWN: 409,
  WHISPER_RATE_LIMITED: 429,
  CHANNEL_CLOSED: 409,
  RATE_LIMITED: 429,
  CONFLICT_REVISION: 409,
  INVALID_COMMAND: 400,
  STORAGE_ERROR: 503,
  INVALID_CREDENTIALS: 401,
  NICKNAME_TAKEN: 409,
  EMAIL_TAKEN: 409,
  WEAK_PASSWORD: 400,
  RECOVERY_CODE_INVALID: 400,
  UNKNOWN_FIELD: 400,
  BOTS_DISABLED: 403,
  NOT_TEST_GAME: 409,
  ROOM_NOT_FOUND: 404,
  ROOM_PASSWORD_REQUIRED: 403,
  ROOM_PASSWORD_INVALID: 403,
  ROOM_IN_PROGRESS: 409,
  ROOM_FULL: 409,
  MAX_PLAYERS_BELOW_SEATED: 409,
};

export interface EngineError {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export function engineError(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): EngineError {
  return details ? { code, message, details } : { code, message };
}
