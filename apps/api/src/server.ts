import { randomUUID, createHash } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import {
  ERROR_STATUS,
  GameSettingsSchema,
  LogQuerySchema,
  type EngineError,
  type GameEvent,
  type ServerEventEnvelope,
} from '@botc/contracts';
import type { PgPool } from './db/pool';
import { GameRepository } from './db/games';
import { SessionRepository } from './db/sessions';
import { AuthEventRepository } from './db/authEvents';
import { AdminRepository } from './db/admin';
import { isUniqueViolation, type StoredUser } from './db/users';
import { ScriptRepository } from './db/scripts';
import { UserRepository } from './db/users';
import { GameStore, type CommandOutcome, type SessionUser } from './gameStore';
import type { RoomRecord, StoredScript } from './db/types';
import { assertEventPayloadSafe, canReceiveEvent } from '@botc/engine';
import { Presence } from './presence';
import { SessionService, sessionCookieOptions } from './auth/session';
import { createPasswordResolver } from './auth/identity';
import { generateRecoveryCode, hashRecoveryCode, verifyRecoveryCode } from './auth/recovery';
import { maskEmail, normalizeEmail } from './auth/email';
import {
  HashQueueFullError,
  hashPassword,
  hashRoomPassword,
  validatePassword,
  validateRoomPassword,
  verifyPassword,
  verifyRoomPassword,
} from './auth/password';
import {
  ACCOUNT_LOCK_MS,
  FailureTracker,
  FailureWindow,
  FixedWindowLimiter,
  LOGIN_IP_RULE,
  NICKNAME_RENAME_RULE,
  REGISTER_IP_RULE,
  ROOM_LIST_RULE,
  ROOM_PASSWORD_RULE,
} from './auth/rate';
import { BotDriver } from './bots/driver';
import { isOriginAllowed, parseOrigins } from './auth/origin';
import { NullVoiceProvider } from './voice/null';
import type { VoiceProvider } from './voice/provider';
import { importOfficialScript } from '@botc/content';

const SESSION_COOKIE = 'botc_sid';

const NicknameSchema = z.string().trim().min(1).max(16);
/** 账号昵称 2–16（设计 §15.6）；游客仍可 1 字，但升级时需补齐。 */
const AccountNicknameSchema = z.string().trim().min(2).max(16);
const EmailSchema = z.string().trim().min(3).max(254).email();
const PasswordSchema = z.string().min(1).max(200);
const SessionBody = z.object({ nickname: NicknameSchema }).strict();
const JoinBody = z.object({ nickname: NicknameSchema }).strict();
const CreateBody = z
  .object({
    nickname: NicknameSchema,
    settings: GameSettingsSchema.partial().optional(),
    /** 测试房间（§2.16.1）：仅 `ENABLE_TEST_BOTS=true` 时生效，否则强制 false。 */
    isTest: z.boolean().optional(),
    /** 建房时选择的剧本（M10）；缺省用内置 TB。 */
    scriptId: z.string().min(1).max(120).optional(),
  })
  .strict();
const RegisterBody = z
  .object({
    nickname: AccountNicknameSchema,
    email: EmailSchema,
    password: PasswordSchema,
    inviteCode: z.string().max(80).optional(),
  })
  .strict();
const LoginBody = z
  .object({ email: z.string().trim().min(1).max(254), password: PasswordSchema })
  .strict();
const RecoverBody = z
  .object({
    email: z.string().trim().min(1).max(254),
    recoveryCode: z.string().min(1).max(64),
    password: PasswordSchema,
  })
  .strict();
const BindEmailBody = z.object({ email: EmailSchema }).strict();
const ProfilePatchBody = z.object({ nickname: AccountNicknameSchema }).strict();
const ChangePasswordBody = z
  .object({ currentPassword: PasswordSchema, newPassword: PasswordSchema })
  .strict();
const SeatBody = z.object({ seat: z.number().int().positive() }).strict();
/** 导入剧本（M10）：正文为 JSON 文本，前端上传文件也是读成文本再提交。 */
const ImportScriptBody = z
  .object({
    json: z.string().min(1).max(2_000_000),
    share: z.boolean().optional(),
  })
  .strict();
const ShareScriptBody = z.object({ shared: z.boolean() }).strict();
const SwitchScriptBody = z.object({ scriptId: z.string().min(1).max(120) }).strict();
/** 大厅加入（§2.17.3）：`as=seat` 自动选最低空位，`as=spectator` 只看不坐。 */
const RoomJoinBody = z
  .object({
    nickname: NicknameSchema.optional(),
    password: z.string().min(1).max(64).optional(),
    as: z.enum(['seat', 'spectator']),
  })
  .strict();
const RoomPasswordBody = z.object({ password: z.string().min(1).max(32).nullable() }).strict();
const RoomListQuerySchema = z
  .object({
    status: z.enum(['waiting', 'playing', 'ended', 'all', 'active']).optional(),
    password: z.enum(['any', 'without']).optional(),
    sort: z.enum(['recent', 'players']).optional(),
    cursor: z.string().min(3).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();

/** `IMAGE_HOST_ALLOWLIST` 默认值（§2.9.1 / D21）。 */
const DEFAULT_IMAGE_HOSTS = [
  'oss.gstonegames.com',
  'clocktower-wiki.gstonegames.com',
  'raw.githubusercontent.com',
];

function parseHostList(raw: string | undefined): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_IMAGE_HOSTS;
}
/** 聊天历史分页（M6）：`beforeAt` + `beforeId` 走 keyset，避免翻页重复/漏读。 */
const ChatQuery = z
  .object({
    channel: z.string().min(1).max(64),
    beforeAt: z.coerce.number().int().nonnegative().optional(),
    beforeId: z.string().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

/** 管理端用户列表（§2.20.3）：搜索按昵称/邮箱前缀，keyset 分页，上限 100。 */
const AdminUserQuery = z
  .object({
    q: z.string().trim().max(120).optional(),
    status: z.enum(['active', 'disabled', 'all']).optional(),
    cursor: z.string().min(3).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();
const AdminAuditQuery = z
  .object({ limit: z.coerce.number().int().min(1).max(50).optional() })
  .strict();
const DisableReasonBody = z.object({ reason: z.string().max(400) }).strict();

function parseCookieHeader(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE && rest.length > 0) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export interface BuiltServer {
  app: FastifyInstance;
  io: Server;
  store: GameStore;
}

export async function buildServer(options: {
  pool: PgPool;
  /** 依赖注入点（§2.10）：R2 换成 LiveKitProvider，不改业务代码。 */
  voice?: VoiceProvider;
}): Promise<BuiltServer> {
  // 前置代理后面必须信任 X-Forwarded-For，否则 request.ip 恒为 127.0.0.1，
  // 登录/注册限流与审计日志会退化成"全站共用一个 IP 桶"。
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    trustProxy: process.env.TRUST_PROXY === 'true',
  });
  await app.register(cookie);

  const gamesRepo = new GameRepository(options.pool);
  const scriptsRepo = new ScriptRepository(options.pool);
  const usersRepo = new UserRepository(options.pool);
  const sessionRepo = new SessionRepository(options.pool);
  const authEventsRepo = new AuthEventRepository(options.pool);
  const adminRepo = new AdminRepository(options.pool);
  const sessionService = new SessionService(sessionRepo);
  const voice = options.voice ?? new NullVoiceProvider();
  const gameSockets = new Map<string, Set<string>>();
  const sockets = new Map<string, Socket>();
  const chatBuckets = new Map<string, number[]>();

  /** sid（cookie 原文）→ 用户缓存；撤销会话时同步清掉，避免"已登出仍可用"。 */
  interface CachedSession {
    user: StoredUser;
    sessionId: string;
  }
  const sessionCache = new Map<string, CachedSession>();
  /** 反向索引：按 sessionId 找到 cookie 原文，用于"退出其他设备"时断开对应 socket。 */
  const sidBySessionId = new Map<string, string>();
  const sidSockets = new Map<string, Set<string>>();

  const publicOrigins = parseOrigins(process.env.PUBLIC_ORIGIN);
  const imageHosts = parseHostList(process.env.IMAGE_HOST_ALLOWLIST);
  /** D20：默认关；打开后导入者才能把剧本共享给所有房间。 */
  const allowGlobalScripts = process.env.ALLOW_GLOBAL_SCRIPTS === 'true';
  const secureCookies = publicOrigins.some((origin) => origin.startsWith('https://'));
  const registrationMode = (process.env.AUTH_REGISTRATION_MODE ?? 'open') as
    'open' | 'invite' | 'closed';
  const inviteCode = process.env.AUTH_INVITE_CODE ?? '';
  const testBotsEnabled = process.env.ENABLE_TEST_BOTS === 'true';
  /** 境内站点备案号：空值时不展示页脚，避免开发环境出现占位。 */
  const icpNumber = process.env.ICP_NUMBER?.trim() || null;
  const icpPoliceNumber = process.env.ICP_POLICE_NUMBER?.trim() || null;

  // 限流额度可按部署调整（默认值即 §2.15.7 的规格）。
  const loginRule = {
    limit: Number(process.env.AUTH_LOGIN_RATE_LIMIT ?? LOGIN_IP_RULE.limit),
    windowMs: LOGIN_IP_RULE.windowMs,
  };
  const registerRule = {
    limit: Number(process.env.AUTH_REGISTER_RATE_LIMIT ?? REGISTER_IP_RULE.limit),
    windowMs: REGISTER_IP_RULE.windowMs,
  };
  const loginLimiter = new FixedWindowLimiter();
  const registerLimiter = new FixedWindowLimiter();
  const recoverLimiter = new FixedWindowLimiter();
  const renameLimiter = new FixedWindowLimiter();
  const roomListLimiter = new FixedWindowLimiter();
  const roomPasswordFailures = new FailureWindow();
  const failures = new FailureTracker();

  const clientIp = (request: FastifyRequest): string | null => request.ip ?? null;

  const cacheSession = (sid: string, user: StoredUser, sessionId: string) => {
    sessionCache.set(sid, { user, sessionId });
    sidBySessionId.set(sessionId, sid);
  };

  /** 清缓存并断开该会话的 socket（§2.15.5）；库里的删除由调用方先做。 */
  const dropSession = (sid: string) => {
    const cached = sessionCache.get(sid);
    sessionCache.delete(sid);
    if (cached) sidBySessionId.delete(cached.sessionId);
    for (const socketId of sidSockets.get(sid) ?? []) {
      sockets.get(socketId)?.disconnect(true);
    }
    sidSockets.delete(sid);
  };

  /** 管理端禁用/强制下线：只清会话缓存；socket 由 `disconnectUserSockets` 带事件关闭。 */
  const forgetUserSessions = (userId: string) => {
    for (const [sid, cached] of [...sessionCache.entries()]) {
      if (cached.user.userId !== userId) continue;
      sessionCache.delete(sid);
      sidBySessionId.delete(cached.sessionId);
      sidSockets.delete(sid);
    }
  };

  /** 主动断开某用户的全部 socket；禁用带 `ACCOUNT_DISABLED`（§2.20.4）。 */
  const disconnectUserSockets = (userId: string, event: 'account.disabled' | 'account.logout') => {
    for (const socket of [...sockets.values()]) {
      if (socket.data.userId !== userId) continue;
      socket.emit(event, {
        reason: event === 'account.disabled' ? 'ACCOUNT_DISABLED' : 'FORCED_LOGOUT',
      });
      // 先让事件出队再断开：立刻 disconnect 会把排队中的包一起丢掉。
      setTimeout(() => socket.disconnect(true), 50);
    }
  };

  const sessionOf = async (sid: string | undefined): Promise<StoredUser | null> => {
    if (!sid) return null;
    const cached = sessionCache.get(sid);
    if (cached) return cached.user;
    const record = await sessionService.resolve(sid);
    if (!record) return null;
    cacheSession(sid, record.user, record.sessionId);
    return record.user;
  };

  const sessionFromRequest = (request: FastifyRequest): Promise<StoredUser | null> =>
    sessionOf(request.cookies[SESSION_COOKIE]);

  const setSessionCookie = (reply: FastifyReply, token: string) => {
    reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(secureCookies));
  };

  /** 凭据变更后同步缓存与在线 socket 的身份快照（昵称/邮箱）。 */
  const syncCachedUser = (user: StoredUser) => {
    for (const cached of sessionCache.values()) {
      if (cached.user.userId === user.userId) cached.user = user;
    }
    for (const socket of sockets.values()) {
      if (socket.data.userId === user.userId) socket.data.nickname = user.nickname;
    }
  };

  /** 撤销会话：清缓存并断开该会话的 socket（§2.15.5）。 */
  const revokeSessionToken = async (token: string) => {
    await sessionService.revoke(token);
    dropSession(token);
  };

  const revokeAllSessions = async (userId: string) => {
    await sessionService.revokeAllForUser(userId);
    for (const [sid, cached] of [...sessionCache.entries()]) {
      if (cached.user.userId === userId) dropSession(sid);
    }
  };

  /** 退出其他设备：保留当前 sid，只清掉同账号的其他缓存与 socket。 */
  const revokeOtherSessions = async (userId: string, keepSid: string) => {
    const revoked = await sessionService.revokeOthers(userId, keepSid);
    for (const [sid, cached] of [...sessionCache.entries()]) {
      if (cached.user.userId === userId && sid !== keepSid) dropSession(sid);
    }
    return revoked;
  };

  const revokeSessionById = async (userId: string, sessionId: string) => {
    const removed = await sessionService.revokeSession(userId, sessionId);
    if (!removed) return false;
    const sid = sidBySessionId.get(sessionId);
    if (sid && sessionCache.get(sid)?.user.userId === userId) dropSession(sid);
    return true;
  };

  /** 游客身份：没有会话就发一个游客会话；已有会话只同步昵称。 */
  const ensureGuest = async (
    request: FastifyRequest,
    reply: FastifyReply,
    nickname: string,
  ): Promise<StoredUser> => {
    const sid = request.cookies[SESSION_COOKIE];
    const existing = await sessionOf(sid);
    if (existing) {
      if (existing.nickname !== nickname && existing.kind !== 'account') {
        await usersRepo.updateNickname(existing.userId, nickname);
        existing.nickname = nickname;
      }
      return existing;
    }
    const user = await usersRepo.createGuest(nickname);
    const issued = await sessionService.issueSession(user.userId, {
      userAgent: request.headers['user-agent'] ?? null,
      ip: clientIp(request),
    });
    setSessionCookie(reply, issued.token);
    cacheSession(issued.token, user, issued.sessionId);
    return user;
  };

  const fail = (reply: FastifyReply, error: EngineError) =>
    reply.code(ERROR_STATUS[error.code] ?? 400).send({ ok: false, error });

  const requireUser = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<StoredUser | null> => {
    const user = await sessionFromRequest(request);
    if (!user) {
      reply
        .code(ERROR_STATUS.AUTH_REQUIRED)
        .send({ ok: false, error: { code: 'AUTH_REQUIRED', message: '请先设置昵称或登录' } });
      return null;
    }
    return user;
  };

  /** 管理端权限（§2.20.2）：`loadSession` 之后再判角色，前端隐藏入口不算防护。 */
  const requireAdmin = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<StoredUser | null> => {
    const user = await requireUser(request, reply);
    if (!user) return null;
    if (user.role !== 'admin') {
      await fail(reply, { code: 'ADMIN_REQUIRED', message: '需要管理员权限' });
      return null;
    }
    return user;
  };

  /** presence 变化走 public 广播，不写事件（§2.6）。 */
  const broadcastPresence = (gameId: string, seat: number, connected: boolean) => {
    const members = gameSockets.get(gameId);
    if (!members) return;
    const payload = { seat, connected, ts: Date.now() };
    for (const socketId of members) sockets.get(socketId)?.emit('presence.changed', payload);
  };

  const presence = new Presence(broadcastPresence);

  let botDriver: BotDriver | null = null;

  /** 仅在 GameStore 事务提交后调用；事务失败时永远不会执行（§2.7 先落库后广播）。 */
  const broadcast = (gameId: string, events: GameEvent[]) => {
    // 机器人等"状态已提交"再行动；即使没人在线（CLI/测试）也要推进测试局。
    botDriver?.schedule(gameId);
    const state = store.get(gameId);
    const members = gameSockets.get(gameId);
    if (!state || !members) return;

    for (const socketId of members) {
      const socket = sockets.get(socketId);
      if (!socket) continue;
      const userId = socket.data.userId as string;
      const seat = store.seatOf(state, userId);
      presence.sync(gameId, seat, socketId);
      const view = store.viewNow(gameId, userId);
      if (view) socket.emit('view', view);
      // 收口：路由判定只认 canReceiveEvent，不再在广播里手写 visibility 分支。
      const viewer = store.viewerFor(state, userId);
      for (const event of events) {
        if (process.env.NODE_ENV !== 'production') assertEventPayloadSafe(event);
        if (!canReceiveEvent(event.visibility, viewer)) continue;
        const envelope: ServerEventEnvelope = {
          seq: event.seq,
          type: event.type,
          payload: event.payload,
          ts: event.at,
        };
        socket.emit('event', envelope);
      }
    }
  };

  const store = new GameStore({
    games: gamesRepo,
    scripts: scriptsRepo,
    onCommitted: broadcast,
    presence: { isConnected: (gameId, seat) => presence.isConnected(gameId, seat) },
    allowGlobalScripts,
  });
  await store.init();

  botDriver = new BotDriver({
    store,
    enabled: testBotsEnabled,
    latencyMs: Number(process.env.BOT_LATENCY ?? 500),
    salt: (gameId) => process.env.BOT_SEED ?? gameId,
    useGhostVote: process.env.BOT_USE_GHOST_VOTE === 'true',
    log: (message, error) => app.log.warn({ error }, message),
  });

  const respondOutcome = (reply: FastifyReply, outcome: CommandOutcome) => {
    if (!outcome.ok) return fail(reply, outcome.error);
    return reply.send({ ok: true, seq: outcome.seq, view: outcome.view });
  };

  const chatLimited = (userId: string): boolean => {
    const now = Date.now();
    const bucket = (chatBuckets.get(userId) ?? []).filter((at) => now - at < 5_000);
    if (bucket.length >= 5) {
      chatBuckets.set(userId, bucket);
      return true;
    }
    bucket.push(now);
    chatBuckets.set(userId, bucket);
    return false;
  };

  /**
   * CSRF（§2.15.6）：配置了 `PUBLIC_ORIGIN` 时，所有非 GET 请求必须来自白名单 Origin。
   * 本地单机开发没配置时跳过（同源 SPA + SameSite=Lax 仍是默认防线）。
   */
  app.addHook('onRequest', async (request, reply) => {
    if (publicOrigins.length === 0) return;
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    if (!isOriginAllowed(request.headers.origin, publicOrigins)) {
      await reply.code(403).send({
        ok: false,
        error: { code: 'AUTH_FORBIDDEN', message: '请求来源不被信任' },
      });
    }
  });

  /**
   * 禁用检查放在会话层（§2.20.2）：禁用后 5 秒内所有请求失效，不需要等 session 过期。
   * 登录与登出例外——登录走统一的 `INVALID_CREDENTIALS`，登出要能清掉残留 cookie。
   */
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/healthz' || request.url === '/api/config') return;
    if (request.url.startsWith('/api/auth/login')) return;
    if (request.url.startsWith('/api/auth/logout')) return;
    const sid = request.cookies[SESSION_COOKIE];
    if (!sid) return;
    const user = await sessionOf(sid);
    if (!user?.disabledAt) return;
    await reply.code(ERROR_STATUS.INVALID_CREDENTIALS).send({
      ok: false,
      error: { code: 'INVALID_CREDENTIALS', message: '账号不可用，请重新登录' },
    });
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // 外链图第二道闸（D21）：img-src 只放行白名单 + self + data:，绝不含通配。
    const imgSrc = ["'self'", 'data:', ...imageHosts.map((host) => `https://${host}`)].join(' ');
    reply.header(
      'Content-Security-Policy',
      `default-src 'self'; frame-ancestors 'none'; img-src ${imgSrc}`,
    );
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (request.url.startsWith('/api/auth')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.get('/healthz', async (_request, reply) => {
    try {
      await options.pool.query('SELECT 1');
      return { ok: true, db: 'up', uptime: process.uptime() };
    } catch {
      return reply.code(503).send({ ok: false, db: 'down', uptime: process.uptime() });
    }
  });

  const scriptSummary = (stored: StoredScript, userId: string | null) => ({
    id: stored.scriptId,
    version: stored.version,
    versionId: stored.id,
    name: stored.name,
    source: stored.source,
    visibility: stored.visibility,
    roleCount: stored.definition.roles.length,
    isCustom: stored.source === 'imported',
    logoUrl: stored.definition.logoUrl,
    compositionSource: stored.definition.setupRatios.length > 0 ? 'script' : 'derived',
    owned: userId !== null && stored.ownerUserId === userId,
  });

  /** 剧本库（M10）：内置 + 自己的导入 + （开关打开时）全局共享。 */
  app.get('/api/scripts', async (request) => {
    const user = await sessionFromRequest(request);
    const scripts = await store.scriptsFor(user?.userId ?? null);
    return { ok: true, scripts: scripts.map((item) => scriptSummary(item, user?.userId ?? null)) };
  });

  /** 导入官方格式 JSON（§2.9.1）：校验一次返回全部问题，成功即进"我的剧本库"（默认私有）。 */
  app.post('/api/scripts/import', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (user.kind !== 'account') {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '导入剧本需要登录账号' });
    }
    const parsed = ImportScriptBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    let raw: unknown;
    try {
      raw = JSON.parse(parsed.data.json);
    } catch {
      return reply.code(400).send({
        ok: false,
        error: { code: 'INVALID_COMMAND', message: 'JSON 解析失败' },
        issues: [{ level: 'error', path: '', message: 'E1 JSON 解析失败' }],
      });
    }
    // 官方文件有两种元信息写法：`{"_meta":{...}}` 或首条 `{"id":"_meta",...}`。
    const metaEntry = Array.isArray(raw)
      ? (raw.find(
          (item) =>
            Boolean(item) &&
            typeof item === 'object' &&
            (item as Record<string, unknown>)._meta !== undefined,
        ) ??
        raw.find(
          (item) =>
            Boolean(item) && typeof item === 'object' && (item as { id?: unknown }).id === '_meta',
        ))
      : undefined;
    const meta =
      metaEntry && typeof metaEntry === 'object'
        ? ((metaEntry as { _meta?: unknown })._meta ?? metaEntry)
        : undefined;
    const rawName =
      meta && typeof meta === 'object' && typeof (meta as { name?: unknown }).name === 'string'
        ? (meta as { name: string }).name
        : '';
    // 同一导入者的同名剧本沿用 script_id，内容变化时由 fingerprint 产生新 version。
    const scriptId = `imported-${user.userId.slice(0, 8)}-${createHash('sha256')
      .update(rawName)
      .digest('hex')
      .slice(0, 8)}`;
    const result = importOfficialScript(raw, {
      scriptId,
      rawBytes: Buffer.byteLength(parsed.data.json, 'utf8'),
      imageHosts,
    });
    if (!result.script) {
      return reply.code(400).send({
        ok: false,
        error: { code: 'INVALID_COMMAND', message: '剧本校验未通过' },
        issues: result.issues,
      });
    }
    const share = parsed.data.share === true && allowGlobalScripts;
    const saved = await scriptsRepo.save(result.script, {
      source: 'imported',
      visibility: share ? 'shared' : 'private',
      ownerUserId: user.userId,
    });
    return {
      ok: true,
      created: saved.created,
      script: scriptSummary(saved.script, user.userId),
      issues: result.issues,
      stats: result.stats,
    };
  });

  /** 共享/收回（D20）：只有导入者本人可以操作，且需要管理员开启全局共享。 */
  app.post('/api/scripts/:id/share', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (!allowGlobalScripts) {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '本部署未开启剧本全局共享' });
    }
    const parsed = ShareScriptBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    const { id } = request.params as { id: string };
    const owned = await scriptsRepo.latestVisible(id, user.userId, true);
    if (!owned || owned.ownerUserId !== user.userId) {
      return fail(reply, { code: 'GAME_NOT_FOUND', message: '剧本不存在' });
    }
    await scriptsRepo.setVisibility(id, user.userId, parsed.data.shared ? 'shared' : 'private');
    const updated = await scriptsRepo.latestVisible(id, user.userId, true);
    return { ok: true, script: updated ? scriptSummary(updated, user.userId) : null };
  });

  app.get('/api/scripts/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = await sessionFromRequest(request);
    const script = await store.script(id, user?.userId ?? null);
    if (!script)
      return reply
        .code(404)
        .send({ ok: false, error: { code: 'GAME_NOT_FOUND', message: '剧本不存在' } });
    return {
      ok: true,
      script: {
        id: script.scriptId,
        version: script.version,
        versionId: script.id,
        source: script.source,
        name: script.name,
        roles: script.definition.roles.map((role) => ({
          id: role.id,
          nameZh: role.nameZh,
          team: role.team,
          abilityText: role.abilityText,
          imageUrl: role.imageUrl,
        })),
      },
    };
  });

  app.post('/api/session', async (request, reply) => {
    const parsed = SessionBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '昵称不合法' } });
    }
    const user = await ensureGuest(request, reply, parsed.data.nickname);
    return { ok: true, user };
  });

  app.get('/api/me', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    return { ok: true, user: publicUser(user) };
  });

  // ---- 账号与认证（§2.15.10） -------------------------------------------
  const withHashGate = async <T>(
    reply: FastifyReply,
    task: () => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false }> => {
    try {
      return { ok: true, value: await task() };
    } catch (error) {
      if (error instanceof HashQueueFullError) {
        await fail(reply, { code: 'RATE_LIMITED', message: '密码校验繁忙，请稍后再试' });
        return { ok: false };
      }
      throw error;
    }
  };

  const tooMany = (reply: FastifyReply) =>
    fail(reply, { code: 'RATE_LIMITED', message: '尝试过于频繁，请稍后再试' });

  const badCredentials = (reply: FastifyReply) =>
    fail(reply, { code: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确' });

  const emailTaken = (reply: FastifyReply) =>
    fail(reply, { code: 'EMAIL_TAKEN', message: '该邮箱已注册' });

  const nicknameTaken = (reply: FastifyReply, message = '该昵称已被使用') =>
    fail(reply, { code: 'NICKNAME_TAKEN', message });

  /** 只回传掩码邮箱：完整邮箱没有读取入口（§2.15.11）。 */
  const publicUser = (user: StoredUser) => ({
    userId: user.userId,
    nickname: user.nickname,
    kind: user.kind,
    email: maskEmail(user.email),
    emailVerified: user.emailVerified,
    /** 前端据此显示管理入口；服务端仍逐请求校验（§2.20.2）。 */
    role: user.role,
  });

  const needsEmail = (user: StoredUser) => user.kind === 'account' && user.email === null;

  const startSession = async (request: FastifyRequest, reply: FastifyReply, user: StoredUser) => {
    const issued = await sessionService.issueSession(user.userId, {
      userAgent: request.headers['user-agent'] ?? null,
      ip: clientIp(request),
    });
    setSessionCookie(reply, issued.token);
    cacheSession(issued.token, user, issued.sessionId);
    return issued;
  };

  /** 邮箱优先；无 @ 时回落到旧 username（仅两段式迁移第一段）。 */
  const credentialOf = async (identifier: string) =>
    (await usersRepo.findCredentialByEmail(identifier)) ??
    (identifier.includes('@') ? null : await usersRepo.findCredentialByUsername(identifier));

  const profileOf = async (user: StoredUser) => {
    const profile = await usersRepo.profile(user.userId);
    if (!profile) return null;
    return {
      userId: profile.user.userId,
      nickname: profile.user.nickname,
      kind: profile.user.kind,
      email: maskEmail(profile.user.email),
      emailVerified: profile.user.emailVerified,
      role: profile.user.role,
      createdAt: profile.createdAt,
      gameCount: profile.gameCount,
      needsEmail: needsEmail(profile.user),
    };
  };

  app.get('/api/config', async () => ({
    ok: true,
    config: {
      testBots: testBotsEnabled,
      registrationMode,
      /** 配置了 PUBLIC_ORIGIN 时会校验 Origin；前端据此提示"跨站请求不可用"。 */
      originGuard: publicOrigins.length > 0,
      /** 外链图标白名单（前端据此做第二道过滤与 CSP 一致性提示）。 */
      imageHosts,
      /** 是否允许把导入剧本共享给所有房间（D20，默认关）。 */
      allowGlobalScripts,
      /** 备案号由部署环境注入，前端不在构建期写死；未配置时为 null。 */
      icpNumber,
      icpPoliceNumber,
    },
  }));

  app.post('/api/auth/register', async (request, reply) => {
    const parsed = RegisterBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '注册信息不合法' } });
    }
    if (registrationMode === 'closed') {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '当前未开放注册' });
    }
    if (!registerLimiter.hit(`register:${clientIp(request)}`, registerRule)) {
      return tooMany(reply);
    }
    if (registrationMode === 'invite' && parsed.data.inviteCode !== inviteCode) {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '邀请码无效' });
    }
    const email = normalizeEmail(parsed.data.email);
    const passwordError = validatePassword(parsed.data.password);
    if (passwordError) return fail(reply, passwordError);
    if (await usersRepo.emailExists(email)) return emailTaken(reply);
    if (await usersRepo.nicknameTaken(parsed.data.nickname, null, true)) {
      return nicknameTaken(reply);
    }

    const recoveryCode = generateRecoveryCode();
    const hashed = await withHashGate(reply, async () => ({
      passwordHash: await hashPassword(parsed.data.password),
      recoveryCodeHash: await hashRecoveryCode(recoveryCode),
    }));
    if (!hashed.ok) return;
    let user: StoredUser;
    try {
      user = await usersRepo.createAccount({
        nickname: parsed.data.nickname,
        email,
        ...hashed.value,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (await usersRepo.emailExists(email)) return emailTaken(reply);
      return nicknameTaken(reply);
    }
    await startSession(request, reply, user);
    await authEventsRepo.record('register', user.userId, clientIp(request));
    return { ok: true, user: publicUser(user), recoveryCode };
  });

  app.post('/api/auth/upgrade', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (user.kind === 'account') {
      return fail(reply, { code: 'INVALID_COMMAND', message: '当前已经是账号' });
    }
    if (registrationMode === 'closed') {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '当前未开放注册' });
    }
    const parsed = RegisterBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '升级信息不合法' } });
    }
    const email = normalizeEmail(parsed.data.email);
    const passwordError = validatePassword(parsed.data.password);
    if (passwordError) return fail(reply, passwordError);
    if (await usersRepo.emailExists(email)) return emailTaken(reply);
    if (await usersRepo.nicknameTaken(parsed.data.nickname, user.userId, true)) {
      return nicknameTaken(reply);
    }

    const recoveryCode = generateRecoveryCode();
    const hashed = await withHashGate(reply, async () => ({
      passwordHash: await hashPassword(parsed.data.password),
      recoveryCodeHash: await hashRecoveryCode(recoveryCode),
    }));
    if (!hashed.ok) return;
    let upgraded: StoredUser;
    try {
      upgraded = await usersRepo.upgradeToAccount(user.userId, {
        nickname: parsed.data.nickname,
        email,
        ...hashed.value,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (await usersRepo.emailExists(email)) return emailTaken(reply);
      return nicknameTaken(reply);
    }
    // 会话固定防护：升级后作废旧游客会话并重新签发（§2.15.1）。
    await revokeAllSessions(user.userId);
    await startSession(request, reply, upgraded);
    await authEventsRepo.record('upgrade', user.userId, clientIp(request));
    return { ok: true, user: publicUser(upgraded), recoveryCode };
  });

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = LoginBody.safeParse(request.body);
    if (!parsed.success) return badCredentials(reply);
    if (!loginLimiter.hit(`login:${clientIp(request)}`, loginRule)) return tooMany(reply);

    const resolver = createPasswordResolver({
      users: usersRepo,
      onRejected: async (userId) => {
        await authEventsRepo.record('login_failed', userId, clientIp(request));
        if (!userId) return;
        if (failures.noteFailure(userId)) {
          await usersRepo.setLockedUntil(userId, Date.now() + ACCOUNT_LOCK_MS);
          await authEventsRepo.record('locked', userId, clientIp(request));
        }
      },
    });
    // 不存在用户 / 密码错 / 账号锁定三条路径同一个码，且都经过一次哈希。
    const resolved = await withHashGate(reply, () =>
      resolver.resolve({
        email: normalizeEmail(parsed.data.email),
        password: parsed.data.password,
      }),
    );
    if (!resolved.ok) return;
    if (!resolved.value) return badCredentials(reply);

    const user = await usersRepo.findById(resolved.value.userId);
    if (!user) return badCredentials(reply);
    // 禁用与"密码错"返回同一个码，避免枚举（§2.20.4）。
    if (user.disabledAt) return badCredentials(reply);
    failures.reset(user.userId);
    await usersRepo.setLockedUntil(user.userId, null);
    await startSession(request, reply, user);
    await authEventsRepo.record('login', user.userId, clientIp(request));
    return { ok: true, user: publicUser(user), needsEmail: needsEmail(user) };
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const sid = request.cookies[SESSION_COOKIE];
    const user = await sessionOf(sid);
    if (sid) await revokeSessionToken(sid);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    await authEventsRepo.record('logout', user?.userId ?? null, clientIp(request));
    return { ok: true };
  });

  app.post('/api/auth/logout-all', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    await revokeAllSessions(user.userId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    await authEventsRepo.record('logout_all', user.userId, clientIp(request));
    return { ok: true };
  });

  /** 退出其他设备：当前会话保留（设计 §15.7）。 */
  app.post('/api/auth/logout-others', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const sid = request.cookies[SESSION_COOKIE];
    if (!sid) {
      return fail(reply, { code: 'AUTH_REQUIRED', message: '未登录' });
    }
    const revoked = await revokeOtherSessions(user.userId, sid);
    await authEventsRepo.record('logout_others', user.userId, clientIp(request));
    return { ok: true, revoked };
  });

  app.post('/api/auth/recover', async (request, reply) => {
    const parsed = RecoverBody.safeParse(request.body);
    if (!parsed.success) {
      return fail(reply, { code: 'RECOVERY_CODE_INVALID', message: '邮箱或恢复码不正确' });
    }
    if (!recoverLimiter.hit(`recover:${clientIp(request)}`, registerRule)) {
      return tooMany(reply);
    }
    const credential = await credentialOf(normalizeEmail(parsed.data.email));
    const valid = await withHashGate(reply, () =>
      verifyRecoveryCode(credential?.recoveryCodeHash ?? null, parsed.data.recoveryCode),
    );
    if (!valid.ok) return;
    if (!credential || credential.kind !== 'account' || !valid.value) {
      return fail(reply, { code: 'RECOVERY_CODE_INVALID', message: '邮箱或恢复码不正确' });
    }
    const passwordError = validatePassword(parsed.data.password);
    if (passwordError) return fail(reply, passwordError);

    const recoveryCode = generateRecoveryCode();
    const hashed = await withHashGate(reply, async () => ({
      passwordHash: await hashPassword(parsed.data.password),
      recoveryCodeHash: await hashRecoveryCode(recoveryCode),
    }));
    if (!hashed.ok) return;
    await usersRepo.setPassword(
      credential.userId,
      hashed.value.passwordHash,
      hashed.value.recoveryCodeHash,
    );
    // 改密后旧会话全失效（§2.15.4）。
    await revokeAllSessions(credential.userId);
    await authEventsRepo.record('recover', credential.userId, clientIp(request));
    return { ok: true, recoveryCode };
  });

  /**
   * 旧 username 账号补邮箱（两段式迁移第一段）。
   * 只在 email 为 NULL 时可用；绑定后邮箱进入不可改状态，和普通账号一致。
   */
  app.post('/api/auth/bind-email', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (user.kind !== 'account') {
      return fail(reply, { code: 'INVALID_COMMAND', message: '请先升级为账号' });
    }
    if (user.email !== null) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '邮箱已设置，不可修改' });
    }
    const parsed = BindEmailBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '邮箱格式不合法' } });
    }
    if (await usersRepo.nicknameTaken(user.nickname, user.userId, true)) {
      return nicknameTaken(reply, '昵称与已有账号冲突，请先在主页修改昵称');
    }
    const email = normalizeEmail(parsed.data.email);
    if (await usersRepo.emailExists(email)) return emailTaken(reply);
    let updated: StoredUser | null;
    try {
      updated = await usersRepo.bindEmail(user.userId, email);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (await usersRepo.emailExists(email)) return emailTaken(reply);
      return nicknameTaken(reply);
    }
    if (!updated) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '邮箱已设置，不可修改' });
    }
    syncCachedUser(updated);
    await authEventsRepo.record('bind_email', user.userId, clientIp(request));
    return { ok: true, user: publicUser(updated) };
  });

  app.get('/api/auth/me', async (request, reply) => {
    const user = await sessionFromRequest(request);
    if (!user) {
      return reply
        .code(ERROR_STATUS.AUTH_REQUIRED)
        .send({ ok: false, error: { code: 'AUTH_REQUIRED', message: '未登录' } });
    }
    return { ok: true, user: publicUser(user), needsEmail: needsEmail(user) };
  });

  // ---- 超级管理员与用户管理（§2.20，D50~D52） ---------------------------
  const codePointLength = (value: string) => [...value].length;

  app.get('/api/admin/users', async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const parsed = AdminUserQuery.safeParse(request.query);
    if (!parsed.success) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '查询参数不合法' });
    }
    let cursor: { createdAt: string; id: string } | null = null;
    if (parsed.data.cursor) {
      const index = parsed.data.cursor.lastIndexOf('|');
      const createdAt = parsed.data.cursor.slice(0, index);
      const id = parsed.data.cursor.slice(index + 1);
      if (index <= 0 || !id) {
        return fail(reply, { code: 'INVALID_COMMAND', message: '游标不合法' });
      }
      cursor = { createdAt, id };
    }
    const page = await adminRepo.listUsers({
      q: parsed.data.q?.trim() ?? '',
      status: parsed.data.status ?? 'all',
      cursor,
      limit: parsed.data.limit ?? 20,
    });
    return { ok: true, users: page.users, nextCursor: page.nextCursor };
  });

  app.post('/api/admin/users/:id/disable', async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const parsed = DisableReasonBody.safeParse(request.body);
    const reason = parsed.success ? parsed.data.reason.trim() : '';
    const length = codePointLength(reason);
    if (!parsed.success || length < 2 || length > 100) {
      return fail(reply, { code: 'INVALID_REASON', message: '请填写禁用原因（2–100 字）' });
    }
    const { id } = request.params as { id: string };
    const target = await usersRepo.findById(id);
    if (!target) return fail(reply, { code: 'USER_NOT_FOUND', message: '用户不存在' });

    const outcome = await adminRepo.disable({
      actorId: admin.userId,
      targetId: id,
      reason,
      ip: clientIp(request),
    });
    if (!outcome.ok) return fail(reply, outcome.error);

    // 会话已在事务内删除，这里清内存缓存；随后断 socket、结束等待中的房间。
    forgetUserSessions(id);
    disconnectUserSockets(id, 'account.disabled');
    for (const roomId of outcome.waitingRoomIds) {
      const ended = await store.execute(
        roomId,
        { userId: id, nickname: target.nickname },
        {
          id: randomUUID(),
          type: 'game.end',
          payload: {},
        },
      );
      if (!ended.ok) {
        request.log.warn(
          { gameId: roomId, code: ended.error.code },
          '禁用说书人后结束等待房间失败',
        );
      }
    }
    return reply.code(204).send();
  });

  app.post('/api/admin/users/:id/enable', async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const { id } = request.params as { id: string };
    const outcome = await adminRepo.enable({
      actorId: admin.userId,
      targetId: id,
      ip: clientIp(request),
    });
    if (!outcome.ok) return fail(reply, outcome.error);
    return reply.code(204).send();
  });

  /** 强制下线：只删会话并断 socket，不改账号状态与座位（§2.20.3）。 */
  app.post('/api/admin/users/:id/logout', async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const { id } = request.params as { id: string };
    const outcome = await adminRepo.forceLogout({
      actorId: admin.userId,
      targetId: id,
      ip: clientIp(request),
    });
    if (!outcome.ok) return fail(reply, outcome.error);
    forgetUserSessions(id);
    disconnectUserSockets(id, 'account.logout');
    return { ok: true, revokedSessions: outcome.revokedSessions };
  });

  app.get('/api/admin/audit', async (request, reply) => {
    const admin = await requireAdmin(request, reply);
    if (!admin) return;
    const parsed = AdminAuditQuery.safeParse(request.query);
    if (!parsed.success) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '查询参数不合法' });
    }
    return { ok: true, entries: await adminRepo.audit(parsed.data.limit ?? 50) };
  });

  // ---- 玩家主页（§2.15.13） ---------------------------------------------
  app.get('/api/me/profile', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const profile = await profileOf(user);
    if (!profile) {
      return fail(reply, { code: 'AUTH_REQUIRED', message: '账号不存在' });
    }
    return { ok: true, profile };
  });

  app.patch('/api/me/profile', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const body = request.body;
    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      Object.keys(body).some((key) => key !== 'nickname')
    ) {
      return fail(reply, { code: 'UNKNOWN_FIELD', message: '包含不可修改的字段' });
    }
    const parsed = ProfilePatchBody.safeParse(body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '昵称不合法' } });
    }
    const nickname = parsed.data.nickname;
    if (nickname === user.nickname) {
      const profile = await profileOf(user);
      return { ok: true, user: publicUser(user), profile };
    }
    if (!renameLimiter.hit(`rename:${user.userId}`, NICKNAME_RENAME_RULE)) return tooMany(reply);
    if (user.kind === 'account' && (await usersRepo.nicknameTaken(nickname, user.userId, true))) {
      return nicknameTaken(reply);
    }
    try {
      await usersRepo.updateNickname(user.userId, nickname);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return nicknameTaken(reply);
    }
    const updated: StoredUser = { ...user, nickname };
    syncCachedUser(updated);
    await authEventsRepo.record('nickname_change', user.userId, clientIp(request));
    const profile = await profileOf(updated);
    return { ok: true, user: publicUser(updated), profile };
  });

  app.post('/api/me/password', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    if (user.kind !== 'account') {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '游客没有密码，请先升级为账号' });
    }
    const parsed = ChangePasswordBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '密码信息不合法' } });
    }
    const credential = await usersRepo.findCredentialById(user.userId);
    const currentOk = await withHashGate(reply, () =>
      verifyPassword(credential?.passwordHash ?? null, parsed.data.currentPassword),
    );
    if (!currentOk.ok) return;
    if (!currentOk.value) {
      return fail(reply, { code: 'INVALID_CREDENTIALS', message: '当前密码不正确' });
    }
    const passwordError = validatePassword(parsed.data.newPassword);
    if (passwordError) return fail(reply, passwordError);
    if (parsed.data.currentPassword === parsed.data.newPassword) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '新密码不能与当前密码相同' });
    }
    const hashed = await withHashGate(reply, () => hashPassword(parsed.data.newPassword));
    if (!hashed.ok) return;
    await usersRepo.updatePassword(user.userId, hashed.value);
    // 改密后作废其余设备，当前会话保留（§2.15.13）。
    const sid = request.cookies[SESSION_COOKIE] ?? '';
    const revoked = sid ? await revokeOtherSessions(user.userId, sid) : 0;
    await authEventsRepo.record('password_change', user.userId, clientIp(request));
    return { ok: true, revoked };
  });

  app.get('/api/me/sessions', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const sessions = await sessionService.listForUser(user.userId, request.cookies[SESSION_COOKIE]);
    return { ok: true, sessions };
  });

  /** 单设备登出：只能删自己的会话；当前会话请走 /api/auth/logout。 */
  app.delete('/api/me/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { id } = request.params as { id?: string };
    if (!id) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '会话不存在' } });
    }
    const sid = request.cookies[SESSION_COOKIE];
    const current = sid ? await sessionService.resolve(sid) : null;
    if (current?.sessionId === id) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '当前设备请使用退出登录' });
    }
    const removed = await revokeSessionById(user.userId, id);
    if (!removed) {
      return fail(reply, { code: 'INVALID_COMMAND', message: '会话不存在' });
    }
    return { ok: true };
  });

  app.get('/api/games', async (request) => {
    // 大厅默认只列进行中（D47）；`status=all` 用于历史局入口。
    const query = request.query as { status?: string };
    return { ok: true, games: await store.listGames(query.status === 'all') };
  });

  /** 大厅卡片只下发聚合信息，`stUserId` / `passwordHash` 永远不出现在响应里。 */
  const roomSummary = (room: RoomRecord) => ({
    id: room.id,
    roomCode: room.roomCode,
    status: room.status,
    scriptName: room.scriptName,
    scriptIsCustom: room.scriptIsCustom,
    stNickname: room.stNickname,
    seated: room.seated,
    maxPlayers: room.maxPlayers,
    hasPassword: room.hasPassword,
    spectatorVision: room.spectatorVision,
    day: room.day,
    createdAt: room.createdAt,
  });

  const publicSettings = (room: RoomRecord) => ({
    maxPlayers: room.settings.maxPlayers,
    spectatorVision: room.settings.spectatorVision,
    whisperVisibility: room.settings.whisperVisibility,
    playerWhisperEnabled: room.settings.playerWhisperEnabled,
    hasPassword: room.hasPassword,
  });

  /** 大厅目录（§2.17.1）：默认等待中 + 游戏中，`status=all` 才含已结束。 */
  app.get('/api/rooms', async (request, reply) => {
    const parsed = RoomListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '查询参数不合法' } });
    }
    if (!roomListLimiter.hit(`rooms:${clientIp(request)}`, ROOM_LIST_RULE)) return tooMany(reply);
    let cursor: { createdAt: string; id: string } | null = null;
    if (parsed.data.cursor) {
      const [at, id] = parsed.data.cursor.split('|');
      if (!at || !id) {
        return reply
          .code(400)
          .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '游标不合法' } });
      }
      cursor = { createdAt: at, id };
    }
    const limit = parsed.data.limit ?? 20;
    const sort = parsed.data.sort ?? 'recent';
    const records = await store.listRooms({
      status: parsed.data.status ?? 'active',
      password: parsed.data.password ?? 'any',
      sort,
      cursor,
      limit,
    });
    const page = records.slice(0, limit);
    const last = page[page.length - 1];
    // `players` 排序没有稳定的 keyset，翻页只在 `recent` 下提供（R1 房间量小）。
    const nextCursor =
      sort === 'recent' && records.length > limit && last
        ? `${last.createdAtCursor}|${last.id}`
        : null;
    return { ok: true, rooms: page.map(roomSummary), nextCursor, serverNow: Date.now() };
  });

  /**
   * 房间码深链（`/g/:code`、`?room=CODE`）：与详情返回同一份公开字段。
   * 静态段优先于 `:id`，房间码仅在读接口上作为别名。
   */
  app.get('/api/rooms/by-code/:code', async (request, reply) => {
    const { code } = request.params as { code: string };
    if (!/^[A-Za-z0-9]{4,12}$/.test(code)) {
      return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    }
    const room = await store.roomDetailByCode(code);
    if (!room) return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    return {
      ok: true,
      room: { ...roomSummary(room), settings: publicSettings(room) },
    };
  });

  /** 房间详情（§2.17.1 / 设计 §15.9）：只给公开设置，不给玩家名单与口令哈希。 */
  app.get('/api/rooms/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const room = await store.roomDetail(id);
    if (!room) return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    return {
      ok: true,
      room: { ...roomSummary(room), settings: publicSettings(room) },
    };
  });

  /**
   * 加入房间（§2.17.3）。校验顺序固定：存在且未结束 → 口令 → 阶段 → 满员 → 幂等。
   * 口令失败按 `(ip, roomId)` 限频，但**从不锁房**。
   */
  app.post('/api/rooms/:id/join', async (request, reply) => {
    const parsed = RoomJoinBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    const { id } = request.params as { id: string };
    const room = await store.roomDetail(id);
    if (!room || room.status === 'ended') {
      return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    }
    const existing = await sessionFromRequest(request);
    const nickname = parsed.data.nickname?.trim() ?? existing?.nickname ?? '';
    if (!existing && !nickname) {
      return fail(reply, { code: 'AUTH_REQUIRED', message: '请先设置昵称' });
    }
    const isSt = existing?.userId === room.stUserId;
    if (room.hasPassword && !isSt) {
      const password = parsed.data.password;
      if (!password) {
        return fail(reply, { code: 'ROOM_PASSWORD_REQUIRED', message: '该房间需要口令' });
      }
      const key = `${clientIp(request) ?? 'unknown'}:${room.id}`;
      // 先取限流状态，校验照常执行：失败与限流的响应时间保持一致。
      const blocked = roomPasswordFailures.blocked(key, ROOM_PASSWORD_RULE);
      const verified = await withHashGate(reply, () =>
        verifyRoomPassword(room.passwordHash, password),
      );
      if (!verified.ok) return;
      if (!verified.value) {
        roomPasswordFailures.note(key, ROOM_PASSWORD_RULE);
        return blocked
          ? tooMany(reply)
          : fail(reply, { code: 'ROOM_PASSWORD_INVALID', message: '房间口令不正确' });
      }
      if (blocked) return tooMany(reply);
      roomPasswordFailures.reset(key);
    }

    const user = existing ?? (await ensureGuest(request, reply, nickname));
    const live = await store.ensure(room.id);
    if (!live) return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    const session: SessionUser = { userId: user.userId, nickname: user.nickname };

    if (isSt) {
      return {
        ok: true,
        gameId: room.id,
        roomCode: room.roomCode,
        view: await store.view(room.id, user.userId),
      };
    }

    if (parsed.data.as === 'spectator') {
      return {
        ok: true,
        gameId: room.id,
        roomCode: room.roomCode,
        view: await store.view(room.id, user.userId),
      };
    }

    const mine = live.state.seats.find((seat) => seat.userId === user.userId);
    if (mine) {
      return {
        ok: true,
        gameId: room.id,
        roomCode: room.roomCode,
        alreadySeated: true,
        view: await store.view(room.id, user.userId),
      };
    }
    if (live.state.phase !== 'lobby') {
      return fail(reply, { code: 'ROOM_IN_PROGRESS', message: '对局已开始，你可以旁观' });
    }
    const target = live.state.seats.find(
      (seat) => seat.index <= room.maxPlayers && seat.userId === null,
    );
    if (!target) return fail(reply, { code: 'ROOM_FULL', message: '房间已满' });
    const outcome = await store.execute(room.id, session, {
      id: randomUUID(),
      type: 'seat.take',
      payload: { seat: target.index },
    });
    if (!outcome.ok) return fail(reply, outcome.error);
    return { ok: true, gameId: room.id, roomCode: room.roomCode, view: outcome.view };
  });

  /** 设置/清除房间口令（§2.17.4）：说书人 + 大厅；口令不写事件、不进 settings。 */
  app.post('/api/rooms/:id/password', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = RoomPasswordBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '房间口令需 4–32 位' } });
    }
    const { id } = request.params as { id: string };
    const room = await store.roomDetail(id);
    if (!room) return fail(reply, { code: 'ROOM_NOT_FOUND', message: '房间不存在或已关闭' });
    const password = parsed.data.password;
    if (password !== null) {
      const invalid = validateRoomPassword(password);
      if (invalid) return fail(reply, invalid);
    }
    const hashed = await withHashGate(reply, async () =>
      password === null ? null : await hashRoomPassword(password),
    );
    if (!hashed.ok) return;
    const outcome = await store.setPassword(id, user, hashed.value);
    if (!outcome.ok) return fail(reply, outcome.error);
    broadcast(id, []);
    return { ok: true, hasPassword: password !== null };
  });

  app.post('/api/games', async (request, reply) => {
    const parsed = CreateBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    const user = await ensureGuest(request, reply, parsed.data.nickname);
    // 游客可以入座打完整局，但不能建房/当说书人（§2.15.8）。
    if (user.kind !== 'account') {
      return fail(reply, { code: 'AUTH_FORBIDDEN', message: '创建房间需要登录账号' });
    }
    const created = await store.create(user, parsed.data.settings, {
      isTest: testBotsEnabled && parsed.data.isTest === true,
      scriptId: parsed.data.scriptId,
    });
    if (!created.ok) return fail(reply, created.error);
    return {
      ok: true,
      gameId: created.state.id,
      roomCode: created.state.roomCode,
      view: store.viewNow(created.state.id, user.userId),
    };
  });

  app.post('/api/games/:code/join', async (request, reply) => {
    const parsed = JoinBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    const { code } = request.params as { code: string };
    const state = await store.findByCode(code);
    if (!state)
      return reply
        .code(404)
        .send({ ok: false, error: { code: 'GAME_NOT_FOUND', message: '房间不存在' } });
    const user = await ensureGuest(request, reply, parsed.data.nickname);
    return {
      ok: true,
      gameId: state.id,
      roomCode: state.roomCode,
      view: store.viewNow(state.id, user.userId),
    };
  });

  app.get('/api/games/:id/view', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { id } = request.params as { id: string };
    const view = await store.view(id, user.userId);
    if (!view)
      return reply
        .code(404)
        .send({ ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } });
    return { ok: true, view };
  });

  /** 复盘导出（M5）：默认脱敏，`reveal=1` 仅说书人可用。 */
  app.get('/api/games/:id/review', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { id } = request.params as { id: string };
    const reveal = (request.query as { reveal?: string }).reveal === '1';
    const outcome = await store.review(id, user, reveal);
    if (!outcome.ok) return fail(reply, outcome.error);
    return { ok: true, review: outcome.review };
  });

  /** 大厅内换剧本（M10）：开局后返回 `SCRIPT_LOCKED`（与设置锁定同一策略）。 */
  app.post('/api/games/:id/script', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = SwitchScriptBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '请求不合法' } });
    }
    const { id } = request.params as { id: string };
    const outcome = await store.setScript(id, user, parsed.data.scriptId);
    if (!outcome.ok) return fail(reply, outcome.error);
    broadcast(id, []);
    return { ok: true, view: outcome.view };
  });

  /** 聊天历史（M6）：只允许读自己可见的频道，分页用 keyset。 */
  app.get('/api/games/:id/chats', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = ChatQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '查询参数不合法' } });
    }
    const { id } = request.params as { id: string };
    const before =
      parsed.data.beforeAt !== undefined && parsed.data.beforeId
        ? { at: parsed.data.beforeAt, id: parsed.data.beforeId }
        : null;
    const outcome = await store.chatHistory(
      id,
      user,
      parsed.data.channel,
      before,
      parsed.data.limit ?? 30,
    );
    if (!outcome.ok) return fail(reply, outcome.error);
    return { ok: true, messages: outcome.messages, hasMore: outcome.hasMore };
  });

  /**
   * 对局日志（§2.18 / D37）：只读合并 `events` + `chats`，可见性与正文都由 `projectLog` 决定。
   * `:id` 兼容房间码，支撑 `/g/:roomCode/log` 深链。
   */
  app.get('/api/games/:id/log', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = LogQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '查询参数不合法' } });
    }
    const { id } = request.params as { id: string };
    const outcome = await store.log(id, user, parsed.data);
    if (!outcome.ok) return fail(reply, outcome.error);
    return { ok: true, ...outcome.page };
  });

  app.post('/api/games/:id/seat', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const parsed = SeatBody.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ ok: false, error: { code: 'INVALID_COMMAND', message: '座位不合法' } });
    }
    const { id } = request.params as { id: string };
    const outcome = await store.execute(id, user, {
      id: randomUUID(),
      type: 'seat.take',
      payload: parsed.data,
    });
    return respondOutcome(reply, outcome);
  });

  app.post('/api/games/:id/commands', async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { id } = request.params as { id: string };
    const body = request.body as { type?: string } | undefined;
    if (body?.type?.startsWith('test.bot.') && !testBotsEnabled) {
      return fail(reply, { code: 'BOTS_DISABLED', message: '本部署未启用测试机器人' });
    }
    if (body?.type === 'chat.send' && chatLimited(user.userId)) {
      return reply
        .code(429)
        .send({ ok: false, error: { code: 'RATE_LIMITED', message: '发言太快，请稍后再试' } });
    }
    const outcome = await store.execute(id, user, body);
    if (!outcome.ok) {
      request.log.warn(
        { code: outcome.error.code, message: outcome.error.message },
        'command rejected',
      );
    }
    return respondOutcome(reply, outcome);
  });

  // 语音本期不暴露任何端点，只保留注入点（D16）。
  void voice;

  const io = new Server(app.server, {
    cors: { origin: true, credentials: true },
    transports: ['websocket', 'polling'],
  });

  io.use(async (socket, next) => {
    try {
      // WebSocket 不受同源策略保护：配置了 PUBLIC_ORIGIN 时必须校验 Origin（§2.15.5）。
      if (!isOriginAllowed(socket.handshake.headers.origin, publicOrigins)) {
        next(new Error('origin_not_allowed'));
        return;
      }
      const sid = parseCookieHeader(socket.handshake.headers.cookie);
      const user = await sessionOf(sid ?? undefined);
      if (!user || !sid || user.disabledAt) {
        next(new Error('unauthorized'));
        return;
      }
      socket.data.userId = user.userId;
      socket.data.nickname = user.nickname;
      socket.data.sid = sid;
      const bucket = sidSockets.get(sid) ?? new Set<string>();
      bucket.add(socket.id);
      sidSockets.set(sid, bucket);
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    sockets.set(socket.id, socket);

    /** 事件分发前再查一次禁用（内存缓存，禁用操作会主动失效缓存并断开连接）。 */
    const blocked = (): boolean => {
      const sid = socket.data.sid as string | undefined;
      return Boolean(sid && sessionCache.get(sid)?.user.disabledAt);
    };
    const rejectBlocked = (
      ack?: (result: CommandOutcome | { ok: false; error: EngineError }) => void,
    ) => {
      ack?.({
        ok: false,
        error: { code: 'INVALID_CREDENTIALS', message: '账号不可用，请重新登录' },
      });
      socket.disconnect(true);
    };

    socket.on(
      'game.join',
      async (payload: { gameId?: string }, ack?: (result: unknown) => void) => {
        if (blocked()) {
          rejectBlocked(ack);
          return;
        }
        const gameId = payload?.gameId;
        try {
          const live = gameId ? await store.ensure(gameId) : null;
          if (!gameId || !live) {
            ack?.({ ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } });
            return;
          }
          if (socket.data.gameId && socket.data.gameId !== gameId) {
            gameSockets.get(socket.data.gameId)?.delete(socket.id);
          }
          socket.data.gameId = gameId;
          const members = gameSockets.get(gameId) ?? new Set<string>();
          members.add(socket.id);
          gameSockets.set(gameId, members);
          const userId = socket.data.userId as string;
          presence.sync(gameId, store.seatOf(live.state, userId), socket.id);
          const view = store.viewNow(gameId, userId);
          if (view) socket.emit('view', view);
          ack?.({ ok: true });
        } catch (error) {
          app.log.error(error, '读取对局失败');
          ack?.({ ok: false, error: { code: 'STORAGE_ERROR', message: '读取对局失败' } });
        }
      },
    );

    socket.on(
      'command',
      async (
        envelope: unknown,
        ack?: (result: CommandOutcome | { ok: false; error: EngineError }) => void,
      ) => {
        if (blocked()) {
          rejectBlocked(ack);
          return;
        }
        const gameId = socket.data.gameId as string | undefined;
        if (!gameId) {
          ack?.({ ok: false, error: { code: 'GAME_NOT_FOUND', message: '尚未加入对局' } });
          return;
        }
        const user: SessionUser = {
          userId: socket.data.userId as string,
          nickname: socket.data.nickname as string,
        };
        const type = (envelope as { type?: string } | null)?.type;
        if (type === 'chat.send' && chatLimited(user.userId)) {
          ack?.({ ok: false, error: { code: 'RATE_LIMITED', message: '发言太快，请稍后再试' } });
          return;
        }
        const outcome = await store.execute(gameId, user, envelope);
        if (outcome.ok) {
          const state = store.get(gameId);
          if (state) presence.sync(gameId, store.seatOf(state, user.userId), socket.id);
        }
        ack?.(outcome);
      },
    );

    socket.on('disconnect', () => {
      sockets.delete(socket.id);
      const sid = socket.data.sid as string | undefined;
      if (sid) sidSockets.get(sid)?.delete(socket.id);
      presence.leave(socket.id);
      const gameId = socket.data.gameId as string | undefined;
      if (gameId) {
        const members = gameSockets.get(gameId);
        members?.delete(socket.id);
        if (members && members.size === 0) gameSockets.delete(gameId);
      }
    });
  });

  app.addHook('onClose', async () => {
    presence.close();
    await io.close();
  });

  return { app, io, store };
}
