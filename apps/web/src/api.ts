import type { ChatMessage, CommandType, GameView, LogKind, LogPage } from '@botc/contracts';

export interface ApiError {
  code: string;
  message: string;
  /** setup 的失败分类（network/auth/permission/version/migration…），只在安装页使用。 */
  details?: Record<string, unknown>;
}

export type ApiResult<T> = ({ ok: true } & T) | { ok: false; error: ApiError };

async function request<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  // 只有带请求体时才声明 JSON：空 body + application/json 会被 Fastify 判成
  // FST_ERR_CTP_EMPTY_JSON_BODY（400），登出/退出设备这类无体请求必须走空头。
  const headers: Record<string, string> = init?.body ? { 'content-type': 'application/json' } : {};
  const response = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    credentials: 'same-origin',
  });
  const body = (await response.json()) as ApiResult<T>;
  return body;
}

export interface AuthUser {
  userId: string;
  nickname: string;
  kind: 'guest' | 'account' | 'bot';
  /** 服务端只回传掩码邮箱；游客为 null。 */
  email: string | null;
  emailVerified: boolean;
  /** 管理入口只对 admin 渲染；服务端仍逐请求校验（§2.20）。 */
  role: 'user' | 'admin';
}

export interface MeProfile extends AuthUser {
  createdAt: number;
  gameCount: number;
  /** 旧 username 账号尚未补邮箱（两段式迁移第一段）。 */
  needsEmail: boolean;
}

export interface SessionInfo {
  id: string;
  uaLabel: string;
  city: string | null;
  lastActiveAt: number;
  createdAt: number;
  current: boolean;
}

export interface AppConfig {
  testBots: boolean;
  registrationMode: 'open' | 'invite' | 'closed';
  originGuard: boolean;
  imageHosts: string[];
  allowGlobalScripts: boolean;
  icpNumber: string | null;
  icpPoliceNumber: string | null;
}

export interface ScriptSummary {
  id: string;
  version: number;
  versionId: string;
  name: string;
  source: 'builtin' | 'imported';
  visibility: 'private' | 'shared';
  roleCount: number;
  isCustom: boolean;
  logoUrl?: string;
  compositionSource: 'script' | 'derived';
  owned: boolean;
}

export interface ScriptIssue {
  level: 'error' | 'warning';
  path: string;
  message: string;
}

export interface ScriptDetail {
  id: string;
  version: number;
  versionId: string;
  source: 'builtin' | 'imported';
  name: string;
  roles: Array<{
    id: string;
    nameZh: string;
    team: string;
    abilityText: string;
    imageUrl?: string;
  }>;
}

export function getScripts() {
  return request<{ scripts: ScriptSummary[] }>('/api/scripts');
}

export function getScript(scriptId: string) {
  return request<{ script: ScriptDetail }>(`/api/scripts/${encodeURIComponent(scriptId)}`);
}

export function importScript(json: string, share: boolean) {
  return request<{
    created: boolean;
    script: ScriptSummary;
    issues: ScriptIssue[];
    stats: { roles: number; travelers: number; images: number; imageFallbacks: number };
  }>('/api/scripts/import', {
    method: 'POST',
    body: JSON.stringify({ json, share }),
  });
}

export function shareScript(scriptId: string, shared: boolean) {
  return request<{ script: ScriptSummary | null }>(
    `/api/scripts/${encodeURIComponent(scriptId)}/share`,
    { method: 'POST', body: JSON.stringify({ shared }) },
  );
}

export function switchScript(gameId: string, scriptId: string) {
  return request<{ view: GameView }>(`/api/games/${gameId}/script`, {
    method: 'POST',
    body: JSON.stringify({ scriptId }),
  });
}

export function getMe() {
  return request<{ user: AuthUser }>('/api/me');
}

export function getConfig() {
  return request<{ config: AppConfig }>('/api/config');
}

export function authMe() {
  return request<{ user: AuthUser; needsEmail: boolean }>('/api/auth/me');
}

export function register(nickname: string, email: string, password: string) {
  return request<{ user: AuthUser; recoveryCode: string }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ nickname, email, password }),
  });
}

export function login(email: string, password: string) {
  return request<{ user: AuthUser; needsEmail: boolean }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function logout() {
  return request<Record<string, never>>('/api/auth/logout', { method: 'POST' });
}

export function logoutOthers() {
  return request<{ revoked: number }>('/api/auth/logout-others', { method: 'POST' });
}

export function logoutSession(sessionId: string) {
  return request<Record<string, never>>(`/api/me/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export function upgrade(nickname: string, email: string, password: string) {
  return request<{ user: AuthUser; recoveryCode: string }>('/api/auth/upgrade', {
    method: 'POST',
    body: JSON.stringify({ nickname, email, password }),
  });
}

export function bindEmail(email: string) {
  return request<{ user: AuthUser }>('/api/auth/bind-email', {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export function recover(email: string, recoveryCode: string, password: string) {
  return request<{ recoveryCode: string }>('/api/auth/recover', {
    method: 'POST',
    body: JSON.stringify({ email, recoveryCode, password }),
  });
}

export function getProfile() {
  return request<{ profile: MeProfile }>('/api/me/profile');
}

/** 邮箱没有写入口（§2.15.10）：这里只允许 nickname。 */
export function updateProfile(nickname: string) {
  return request<{ user: AuthUser; profile: MeProfile }>('/api/me/profile', {
    method: 'PATCH',
    body: JSON.stringify({ nickname }),
  });
}

export function changePassword(currentPassword: string, newPassword: string) {
  return request<{ revoked: number }>('/api/me/password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export function getSessions() {
  return request<{ sessions: SessionInfo[] }>('/api/me/sessions');
}

export function createGame(
  nickname: string,
  options: {
    isTest?: boolean;
    scriptId?: string;
    settings?: { whisperVisibility: 'public' | 'hidden' };
  } = {},
) {
  return request<{ gameId: string; roomCode: string; view: GameView }>('/api/games', {
    method: 'POST',
    body: JSON.stringify({
      nickname,
      isTest: options.isTest,
      scriptId: options.scriptId,
      settings: options.settings,
    }),
  });
}

/** 大厅卡片（§2.17.1）：只有聚合信息，不含任何身份或名单。 */
export interface RoomSummary {
  id: string;
  roomCode: string;
  status: 'waiting' | 'playing' | 'ended';
  scriptName: string;
  scriptIsCustom: boolean;
  stNickname: string;
  seated: number;
  maxPlayers: number;
  hasPassword: boolean;
  /** 公开设置：卡片据此区分旁观视野（设计 §15.2）。 */
  spectatorVision: 'player' | 'storyteller';
  day: number;
  createdAt: number;
}

/** 房间详情：公开设置 + 卡片信息，不含玩家名单与口令哈希（设计 §15.9）。 */
export interface PublicSettings {
  maxPlayers: number;
  spectatorVision: 'player' | 'storyteller';
  whisperVisibility: 'public' | 'hidden';
  playerWhisperEnabled: boolean;
  hasPassword: boolean;
}

export interface RoomDetail extends RoomSummary {
  settings: PublicSettings;
}

export function listRooms(
  query: { status?: 'waiting' | 'playing' | 'ended' | 'all'; limit?: number } = {},
) {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const search = params.toString();
  return request<{ rooms: RoomSummary[]; nextCursor: string | null; serverNow: number }>(
    `/api/rooms${search ? `?${search}` : ''}`,
  );
}

export function getRoom(roomId: string) {
  return request<{ room: RoomDetail }>(`/api/rooms/${encodeURIComponent(roomId)}`);
}

/** 房间码深链（`/g/:code`、`?room=CODE`）：按码取详情，入房仍走 `joinRoom`。 */
export function getRoomByCode(roomCode: string) {
  return request<{ room: RoomDetail }>(
    `/api/rooms/by-code/${encodeURIComponent(roomCode.toUpperCase())}`,
  );
}

/** 加入房间：`as=seat` 由服务端选最低空位；`as=spectator` 只旁观。 */
export function joinRoom(
  roomId: string,
  options: { as: 'seat' | 'spectator'; nickname?: string; password?: string },
) {
  return request<{ gameId: string; roomCode: string; alreadySeated?: boolean; view: GameView }>(
    `/api/rooms/${encodeURIComponent(roomId)}/join`,
    { method: 'POST', body: JSON.stringify(options) },
  );
}

/** 设置/清除房间口令（说书人 + 大厅）：口令只上行，不回读。 */
export function setRoomPassword(roomId: string, password: string | null) {
  return request<{ hasPassword: boolean }>(`/api/rooms/${encodeURIComponent(roomId)}/password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function takeSeat(gameId: string, seat: number) {
  return request<{ seq: number; view: GameView }>(`/api/games/${gameId}/seat`, {
    method: 'POST',
    body: JSON.stringify({ seat }),
  });
}

/** 断线/冲突后的权威快照；与 socket 的 `view` 同源。 */
export function getView(gameId: string) {
  return request<{ view: GameView }>(`/api/games/${gameId}/view`);
}

/** 复盘导出地址（M5）：脱敏默认，`reveal` 由服务端二次校验身份。 */
export function reviewPath(gameId: string, reveal: boolean): string {
  return `/api/games/${gameId}/review${reveal ? '?reveal=1' : ''}`;
}

export function getChats(
  gameId: string,
  channel: string,
  before?: { at: number; id: string },
  limit = 30,
) {
  const params = new URLSearchParams({ channel, limit: String(limit) });
  if (before) {
    params.set('beforeAt', String(before.at));
    params.set('beforeId', before.id);
  }
  return request<{ messages: ChatMessage[]; hasMore: boolean }>(
    `/api/games/${gameId}/chats?${params.toString()}`,
  );
}

export function sendCommand(gameId: string, type: CommandType, payload: unknown = {}) {
  return request<{ seq: number; view: GameView }>(`/api/games/${gameId}/commands`, {
    method: 'POST',
    body: JSON.stringify({ id: crypto.randomUUID(), type, payload }),
  });
}

/**
 * 对局日志（§2.18）。`key` 可以是 gameId 或房间码（深链 `/g/:code/log` 只有后者）；
 * 带 `since` 时服务端只返回 `newCount`，用于"有 N 条新记录"提示。
 */
export function getLog(
  key: string,
  query: {
    kind?: LogKind;
    day?: number;
    channel?: string;
    cursor?: string;
    since?: string;
    limit?: number;
  } = {},
) {
  const params = new URLSearchParams();
  if (query.kind && query.kind !== 'all') params.set('kind', query.kind);
  if (query.day !== undefined) params.set('day', String(query.day));
  if (query.channel) params.set('channel', query.channel);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.since) params.set('since', query.since);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const search = params.toString();
  return request<LogPage>(`/api/games/${encodeURIComponent(key)}/log${search ? `?${search}` : ''}`);
}

// ---- 首次安装（§2.19） ---------------------------------------------------
// 口令只放请求头，不进 URL / body / 本地存储；页面刷新后需重新粘贴。

export interface SetupStatus {
  initialized: boolean;
  mode?: string;
  version: string;
}

export interface SetupDbConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean;
}

export interface SetupDbTestResult {
  serverVersion: string;
  latencyMs: number;
  /** false 表示库还不存在，db/init 会自动创建。 */
  databaseExists: boolean;
}

export interface SetupInitResult {
  migrated: boolean;
  migrations: number;
  created?: boolean;
  alreadyInitialized?: boolean;
}

async function setupRequest<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    'x-setup-token': token,
    ...(init.body ? { 'content-type': 'application/json' } : {}),
  };
  const response = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    credentials: 'same-origin',
  });
  const body = (await response.json()) as ApiResult<T>;
  return body;
}

export function getSetupStatus() {
  return request<{ initialized: boolean; mode?: string; version: string }>('/api/setup/status');
}

export function verifySetupToken(token: string) {
  return setupRequest<Record<string, never>>(token, '/api/setup/token', { method: 'POST' });
}

export function setupDbTest(token: string, config: SetupDbConfig) {
  return setupRequest<SetupDbTestResult>(token, '/api/setup/db/test', {
    method: 'POST',
    body: JSON.stringify(config),
  });
}

export function setupDbInit(token: string) {
  return setupRequest<SetupInitResult>(token, '/api/setup/db/init', { method: 'POST' });
}

export function setupCreateAdmin(
  token: string,
  input: { email: string; nickname: string; password: string },
) {
  return setupRequest<{ userId: string; alreadyInitialized?: boolean }>(token, '/api/setup/admin', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function setupFinish(token: string) {
  return setupRequest<{ finished: boolean }>(token, '/api/setup/finish', { method: 'POST' });
}

// ---- 超级管理员 / 用户管理（§2.20） --------------------------------------

export interface AdminUser {
  id: string;
  nickname: string;
  emailMasked: string | null;
  role: 'user' | 'admin';
  status: 'active' | 'disabled';
  disabledAt: number | null;
  disabledReason: string | null;
  lastLoginAt: number | null;
  createdAt: number;
  sessionCount: number;
}

export interface AdminUserPage {
  users: AdminUser[];
  nextCursor: string | null;
}

export function listAdminUsers(
  query: {
    q?: string;
    status?: 'all' | 'active' | 'disabled';
    cursor?: string;
    limit?: number;
  } = {},
) {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.status) params.set('status', query.status);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  const search = params.toString();
  return request<AdminUserPage>(`/api/admin/users${search ? `?${search}` : ''}`);
}

async function adminRequest<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  const headers: Record<string, string> = init.body ? { 'content-type': 'application/json' } : {};
  const response = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    credentials: 'same-origin',
  });
  if (response.status === 204) return { ok: true } as ApiResult<T>;
  return (await response.json()) as ApiResult<T>;
}

export function disableUser(userId: string, reason: string) {
  return adminRequest<Record<string, never>>(
    `/api/admin/users/${encodeURIComponent(userId)}/disable`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export function enableUser(userId: string) {
  return adminRequest<Record<string, never>>(
    `/api/admin/users/${encodeURIComponent(userId)}/enable`,
    { method: 'POST' },
  );
}

export function forceLogoutUser(userId: string) {
  return adminRequest<{ revokedSessions: number }>(
    `/api/admin/users/${encodeURIComponent(userId)}/logout`,
    { method: 'POST' },
  );
}
