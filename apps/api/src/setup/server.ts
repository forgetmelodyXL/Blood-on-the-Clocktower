import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ERROR_STATUS } from '@botc/contracts';
import { FixedWindowLimiter } from '../auth/rate';
import { hashPassword, validatePassword } from '../auth/password';
import { normalizeUsername, validateNickname, validateUsername } from '../auth/username';
import { isUniqueViolation, UserRepository } from '../db/users';
import { databaseUrlOf, writeInstanceConfig, type SetupDbConfig } from './instance';
import { initializeDatabase, testConnection } from './database';
import type { SetupToken } from './token';
import pg from 'pg';

const { Pool } = pg;

const DbBody = z
  .object({
    host: z.string().trim().min(1).max(255),
    port: z.coerce.number().int().min(1).max(65_535),
    user: z.string().trim().min(1).max(120),
    password: z.string().max(200),
    database: z
      .string()
      .trim()
      .min(1)
      .max(63)
      .regex(/^[A-Za-z0-9_-]+$/, '数据库名只允许字母、数字、下划线与连字符'),
    ssl: z.boolean().optional(),
  })
  .strict();

const AdminBody = z
  .object({
    nickname: z.string().trim().min(1).max(200),
    username: z.string().trim().min(1).max(64),
    password: z.string().min(10).max(72),
  })
  .strict();

export interface SetupServerOptions {
  token: SetupToken;
  configPath: string;
  /** 进程退出注入点：测试里替换为记录调用，生产用 `process.exit`。 */
  exit?: (code: number) => void;
  version?: string;
  /** 前端构建产物目录；缺省时按仓库布局探测，找不到就返回极简内置页。 */
  webDist?: string | null;
}

export interface SetupState {
  tested: SetupDbConfig | null;
  migrated: boolean;
  migrations: number;
  adminUserId: string | null;
}

const FALLBACK_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<meta name="robots" content="noindex" />
<title>钟楼谜团 · 首次安装</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1318;color:#e6e9ee;
       font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  main{width:min(36rem,calc(100% - 2rem));padding:2rem;background:#141a21;border:1px solid #303b49;border-radius:12px}
  h1{margin:0 0 .5rem;font-size:22px}
  p{margin:.5rem 0;color:#c3cad4}
  code{font-family:ui-monospace,Menlo,monospace;color:#dfc186}
  .note{margin-top:1rem;padding:.75rem 1rem;border:1px solid #6d5222;border-radius:8px;color:#dfc186}
</style></head>
<body><main>
  <h1>钟楼谜团 · 首次安装</h1>
  <p>服务已进入 setup 模式，只监听 <code>127.0.0.1:8080</code>，尚未连接数据库。</p>
  <p>安装口令已写入服务器上的 <code>setup-token</code>（0600），并打印在进程启动横幅里。</p>
  <p class="note">未找到前端构建产物，当前显示内置极简页。同步前端静态文件后刷新本页即可使用完整安装向导。</p>
  <p>接口就绪：<code>/api/setup/status</code>、<code>/healthz</code>。请通过 HTTPS 或 SSH 隧道访问，口令不会出现在 URL 里。</p>
</main></body></html>`;

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function resolveWebDist(configured?: string | null): Promise<string | null> {
  const candidates = [
    configured ?? null,
    process.env.WEB_DIST ?? null,
    fileURLToPath(new URL('../../../web/dist/', import.meta.url)),
    fileURLToPath(new URL('../../web/dist/', import.meta.url)),
    path.join(process.cwd(), 'apps/web/dist'),
  ].filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    if (await isFile(path.join(candidate, 'index.html'))) return candidate;
  }
  return null;
}

function tokenHeader(request: FastifyRequest): string | undefined {
  const raw = request.headers['x-setup-token'];
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * setup 模式（§2.19）：只挂 `/api/setup/*`、`/healthz` 与安装页，其余一律 404。
 * 不连数据库、不注册业务路由——连接串要等 db/test 通过后才存在。
 */
export async function buildSetupServer(options: SetupServerOptions): Promise<{
  app: FastifyInstance;
  state: SetupState;
}> {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const version = options.version ?? process.env.BOTC_VERSION ?? '0.1.0';
  // 显式传 null 表示"强制内置页"（测试与无静态产物的最小部署）；缺省才按仓库布局探测。
  const webDist = options.webDist === null ? null : await resolveWebDist(options.webDist);

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
  const dbLimiter = new FixedWindowLimiter();
  const setupLimiter = new FixedWindowLimiter();
  const state: SetupState = { tested: null, migrated: false, migrations: 0, adminUserId: null };

  const setupError = (
    reply: FastifyReply,
    code: keyof typeof ERROR_STATUS,
    message: string,
    details?: Record<string, unknown>,
  ) =>
    reply
      .code(ERROR_STATUS[code])
      .send({ ok: false, error: { code, message, ...(details ? { details } : {}) } });

  /** 返回 true 表示已拒绝并写好响应；调用方直接 return，避免重复 send。 */
  const rejectToken = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const query = request.query as Record<string, unknown> | undefined;
    const body = request.body as Record<string, unknown> | undefined;
    if (query && typeof query === 'object' && 'token' in query) {
      await options.token.verify(undefined);
      setupError(reply, 'SETUP_TOKEN_INVALID', '口令不正确或已过期');
      return true;
    }
    if (body && typeof body === 'object' && !Array.isArray(body) && 'token' in body) {
      await options.token.verify(undefined);
      setupError(reply, 'SETUP_TOKEN_INVALID', '口令不正确或已过期');
      return true;
    }
    const value = tokenHeader(request);
    if (!value) {
      setupError(reply, 'SETUP_TOKEN_REQUIRED', '缺少安装口令');
      return true;
    }
    const verified = await options.token.verify(value);
    if (!verified.ok) {
      setupError(reply, 'SETUP_TOKEN_INVALID', '口令不正确或已过期');
      return true;
    }
    return false;
  };

  const clientIp = (request: FastifyRequest) => request.ip ?? 'unknown';

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Robots-Tag', 'noindex, nofollow');
    reply.header('Referrer-Policy', 'no-referrer');
    if (request.url.startsWith('/setup') || request.url.startsWith('/api/setup')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  app.get('/healthz', async () => ({
    ok: true,
    mode: 'setup',
    db: 'not-configured',
    uptime: process.uptime(),
  }));

  /** 免 token：前端据此区分 open / closed（404 也视为已关闭）。 */
  app.get('/api/setup/status', async () => ({
    ok: true,
    initialized: false,
    mode: 'setup',
    version,
  }));

  /** 口令校验步骤单独一个接口：把"验证口令"与"测试数据库"分开，错误可分类。 */
  app.post('/api/setup/token', async (request, reply) => {
    if (!setupLimiter.hit(`setup:${clientIp(request)}`, { limit: 10, windowMs: 60_000 })) {
      return setupError(reply, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }
    if (await rejectToken(request, reply)) return;
    return { ok: true };
  });

  app.post('/api/setup/db/test', async (request, reply) => {
    if (!dbLimiter.hit(`db:${clientIp(request)}`, { limit: 5, windowMs: 60_000 })) {
      return setupError(reply, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }
    if (await rejectToken(request, reply)) return;
    const parsed = DbBody.safeParse(request.body);
    if (!parsed.success) {
      return setupError(reply, 'INVALID_COMMAND', '数据库连接参数不合法');
    }
    const result = await testConnection(parsed.data);
    if (!result.ok) {
      return setupError(
        reply,
        'SETUP_DB_UNREACHABLE',
        result.reason === 'auth' ? '用户名或密码不正确' : result.message,
        { reason: result.reason },
      );
    }
    state.tested = parsed.data;
    return {
      ok: true,
      serverVersion: result.serverVersion,
      latencyMs: result.latencyMs,
      databaseExists: result.databaseExists,
    };
  });

  app.post('/api/setup/db/init', async (request, reply) => {
    if (!setupLimiter.hit(`setup:${clientIp(request)}`, { limit: 10, windowMs: 60_000 })) {
      return setupError(reply, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }
    if (await rejectToken(request, reply)) return;
    if (state.migrated) {
      return { ok: true, migrated: false, migrations: 0, alreadyInitialized: true };
    }
    const tested = state.tested;
    if (!tested) {
      return setupError(reply, 'SETUP_DB_UNREACHABLE', '请先测试连接，通过后再建库');
    }
    const result = await initializeDatabase(tested);
    if (!result.ok) {
      const code =
        result.reason === 'permission'
          ? 'SETUP_DB_NO_CREATE_PERMISSION'
          : result.reason === 'migration'
            ? 'SETUP_DB_MIGRATION_FAILED'
            : 'SETUP_DB_UNREACHABLE';
      return setupError(reply, code, result.message, { reason: result.reason });
    }
    state.migrated = true;
    state.migrations = result.migrations;
    state.adminUserId = result.adminUserId;
    return {
      ok: true,
      migrated: true,
      migrations: result.migrations,
      created: result.created,
      alreadyInitialized: result.adminUserId !== null,
    };
  });

  app.post('/api/setup/admin', async (request, reply) => {
    if (!setupLimiter.hit(`setup:${clientIp(request)}`, { limit: 10, windowMs: 60_000 })) {
      return setupError(reply, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }
    if (await rejectToken(request, reply)) return;
    const tested = state.tested;
    if (!state.migrated || !tested) {
      return setupError(reply, 'INVALID_COMMAND', '请先完成建库与迁移');
    }
    if (state.adminUserId) {
      return { ok: true, userId: state.adminUserId, alreadyInitialized: true };
    }
    const parsed = AdminBody.safeParse(request.body);
    if (!parsed.success) {
      return setupError(reply, 'INVALID_COMMAND', '管理员信息不合法');
    }
    const nickname = parsed.data.nickname.trim();
    const nicknameError = validateNickname(nickname);
    if (nicknameError) {
      return setupError(reply, nicknameError.code, nicknameError.message);
    }
    const username = normalizeUsername(parsed.data.username);
    const usernameError = validateUsername(username);
    if (usernameError) {
      return setupError(reply, usernameError.code, usernameError.message);
    }
    const passwordError = validatePassword(parsed.data.password, { username });
    if (passwordError) {
      return setupError(reply, passwordError.code, passwordError.message);
    }

    const pool = new Pool({
      connectionString: databaseUrlOf(tested),
      max: 2,
      connectionTimeoutMillis: 5_000,
    });
    const users = new UserRepository(pool);
    try {
      const existing = await users.firstActiveAdminId();
      if (existing) {
        state.adminUserId = existing;
        return { ok: true, userId: existing, alreadyInitialized: true };
      }
      const user = await users.createAccount({
        nickname,
        username,
        passwordHash: await hashPassword(parsed.data.password),
        recoveryCodeHash: null,
        role: 'admin',
      });
      state.adminUserId = user.userId;
      return { ok: true, userId: user.userId };
    } catch (error) {
      if (isUniqueViolation(error)) {
        if (await users.usernameTaken(username)) {
          return setupError(reply, 'USERNAME_TAKEN', '该用户名已被使用');
        }
        return setupError(reply, 'NICKNAME_TAKEN', '该昵称已被使用');
      }
      throw error;
    } finally {
      await pool.end().catch(() => undefined);
    }
  });

  app.post('/api/setup/finish', async (request, reply) => {
    if (!setupLimiter.hit(`setup:${clientIp(request)}`, { limit: 10, windowMs: 60_000 })) {
      return setupError(reply, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
    }
    if (await rejectToken(request, reply)) return;
    const tested = state.tested;
    const adminUserId = state.adminUserId;
    if (!state.migrated || !tested) {
      return setupError(reply, 'INVALID_COMMAND', '请先完成建库与迁移');
    }
    if (!adminUserId) {
      return setupError(reply, 'INVALID_COMMAND', '请先创建首个管理员');
    }

    // 落盘只保留连接串与不含口令的展示信息（§2.19.1）。
    const database = {
      host: tested.host,
      port: tested.port,
      user: tested.user,
      database: tested.database,
      ssl: tested.ssl,
    };
    try {
      await writeInstanceConfig(options.configPath, {
        version: 1,
        databaseUrl: databaseUrlOf(tested),
        database,
        adminUserId,
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      app.log.error({ error }, '写入 instance.json 失败');
      return setupError(reply, 'STORAGE_ERROR', '配置写入失败，请检查目录权限后重试');
    }
    await options.token.destroy();
    // 先让响应发出去，再交给 systemd 的 Restart=always 拉起重启（§2.19.3：不做热切换）。
    setTimeout(() => exit(0), 100).unref?.();
    return { ok: true, finished: true };
  });

  app.get('/setup', serveSetupPage);
  app.get('/setup/', serveSetupPage);
  app.get('/assets/*', async (request, reply) => {
    if (!webDist) return reply.code(404).send({ ok: false });
    const relative = (request.params as { '*': string })['*'] ?? '';
    const target = path.resolve(webDist, 'assets', relative);
    if (!target.startsWith(path.resolve(webDist, 'assets') + path.sep)) {
      return reply.code(404).send({ ok: false });
    }
    try {
      const body = await readFile(target);
      reply.header(
        'Content-Type',
        MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      );
      reply.header('Cache-Control', 'no-store');
      return reply.send(body);
    } catch {
      return reply.code(404).send({ ok: false });
    }
  });

  async function serveSetupPage(_request: FastifyRequest, reply: FastifyReply) {
    if (!webDist) {
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return reply.send(FALLBACK_HTML);
    }
    try {
      const html = await readFile(path.join(webDist, 'index.html'), 'utf8');
      reply.header('Content-Type', 'text/html; charset=utf-8');
      reply.header('Cache-Control', 'no-store');
      return reply.send(html);
    } catch {
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return reply.send(FALLBACK_HTML);
    }
  }

  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '页面不存在' } }),
  );

  app.setErrorHandler((error, _request, reply) => {
    app.log.error({ error }, 'setup 请求失败');
    return reply
      .code(500)
      .send({ ok: false, error: { code: 'STORAGE_ERROR', message: '安装流程出错，请重试' } });
  });

  return { app, state };
}
