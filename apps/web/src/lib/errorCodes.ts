import type { ErrorCode } from '@botc/contracts';

/**
 * 错误码 → 文案（§2.6）。`message` 只作兜底，避免把服务端内部措辞当接口。
 * `hidden` 耳语模式下 `WHISPER_PEER_BUSY` / 被拒 / 离线统一为 `WHISPER_UNAVAILABLE`（§5.2）：
 * 文案只说"无法接通"，不解释原因；`WHISPER_SELF_BUSY` 不合并，给出可操作提示。
 */
export const ERROR_TEXT: Record<ErrorCode, string> = {
  AUTH_REQUIRED: '请先登录',
  AUTH_FORBIDDEN: '没有权限执行该操作',
  GAME_NOT_FOUND: '房间不存在或已散场',
  GAME_ENDED: '对局已结束',
  GAME_ALREADY_ENDED: '对局已经结束',
  PHASE_NOT_ALLOWED: '当前阶段不能这么做',
  SETTINGS_LOCKED: '房间设置已锁定',
  SCRIPT_LOCKED: '剧本已锁定',
  SEAT_INVALID: '座位不存在或未就座',
  SEAT_TAKEN: '该座位已被占用',
  NOT_SEATED: '请先坐下',
  ROLE_NOT_DEALT: '还没有发牌',
  NOMINATION_NOT_ALLOWED: '现在不能提名',
  VOTE_NOT_ALLOWED: '现在不能投票',
  WHISPER_SELF_BUSY: '你正在另一个私聊中，先退出才能发起新的私聊',
  WHISPER_PEER_BUSY: '对方正在另一个私聊中，请稍后再试或先退出你的私聊',
  WHISPER_UNAVAILABLE: '暂时无法接通',
  WHISPER_COOLDOWN: '请稍后再邀请',
  WHISPER_RATE_LIMITED: '发起耳语过于频繁',
  CHANNEL_CLOSED: '该频道当前不可用',
  RATE_LIMITED: '操作太快，请稍后再试',
  CONFLICT_REVISION: '状态已变化，已刷新',
  INVALID_COMMAND: '请求不合法',
  STORAGE_ERROR: '操作未保存，请重试',
  INVALID_CREDENTIALS: '用户名或密码不正确',
  NICKNAME_TAKEN: '该昵称已被使用',
  USERNAME_TAKEN: '该用户名已被使用',
  EMAIL_TAKEN: '该邮箱已注册',
  EMAIL_ALREADY_BOUND: '邮箱已绑定，不可自行换绑',
  INVALID_USERNAME: '用户名需 3–20 位字母/数字/下划线，且以字母开头',
  INVALID_EMAIL: '请输入有效的邮箱地址',
  WEAK_PASSWORD: '密码需 10–72 位，且同时包含字母与数字',
  RECOVERY_CODE_INVALID: '恢复码无效或已过期',
  UNKNOWN_FIELD: '该字段不可修改',
  BOTS_DISABLED: '服务端未开启测试机器人（需 ENABLE_TEST_BOTS=true）',
  NOT_TEST_GAME: '不是测试房间',
  ROOM_NOT_FOUND: '房间不存在或已关闭',
  ROOM_PASSWORD_REQUIRED: '该房间需要口令',
  // 设计 §15.5：口令错误与房间不存在在界面上合并为同一条提示。
  ROOM_PASSWORD_INVALID: '房间码或口令不正确，请确认后重试',
  ROOM_IN_PROGRESS: '对局已开始，你可以旁观',
  ROOM_FULL: '房间已满',
  MAX_PLAYERS_BELOW_SEATED: '人数上限不能低于已入座人数',
  ADMIN_REQUIRED: '需要管理员权限',
  USER_NOT_FOUND: '用户不存在',
  SELF_ADMIN_ACTION_FORBIDDEN: '不能操作自己',
  LAST_ADMIN_REQUIRED: '至少保留一名可用管理员',
  DISABLE_REQUIRES_GAME_END: '该用户是进行中对局的说书人，请先结束对局',
  INVALID_REASON: '请填写禁用原因（2–100 字）',
  SETUP_TOKEN_REQUIRED: '请先填写安装口令',
  SETUP_TOKEN_INVALID: '口令不正确或已过期',
  SETUP_ALREADY_DONE: '安装入口已关闭',
  SETUP_DB_UNREACHABLE: '数据库不可达',
  SETUP_DB_NO_CREATE_PERMISSION: '该数据库用户没有建库权限',
  SETUP_DB_MIGRATION_FAILED: '迁移未完成',
};

export interface UiError {
  code: string;
  message: string;
}

export function textOf(error: UiError | undefined): string {
  if (!error) return '操作失败';
  const mapped = ERROR_TEXT[error.code as ErrorCode];
  return mapped ?? error.message;
}
