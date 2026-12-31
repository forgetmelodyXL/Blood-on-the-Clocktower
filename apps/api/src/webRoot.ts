import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function contentTypeOf(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function isSocketPath(pathname: string): boolean {
  return pathname === '/socket.io' || pathname.startsWith('/socket.io/');
}

/**
 * 正常模式静态托管（`WEB_ROOT` 有值时才启用）：
 * - `/` 与 `/assets/*` 直接读构建产物；
 * - 其余 GET 深链回 `index.html`，交给前端路由；
 * - `/api`、`/socket.io` 永不回 index，未知接口仍是 JSON 错误。
 *
 * 与接口的优先级由 Fastify 路由保证：静态只注册 GET，`setNotFoundHandler`
 * 只在所有业务路由都没命中后执行，不会吞掉 `/api`。
 */
export async function registerWebRoot(app: FastifyInstance, root: string): Promise<boolean> {
  const rootDir = path.resolve(root);
  const indexPath = path.join(rootDir, 'index.html');
  let indexHtml: Buffer;
  try {
    indexHtml = await readFile(indexPath);
  } catch {
    return false;
  }

  const sendIndex = (reply: FastifyReply) =>
    reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(indexHtml);

  /** 只允许 webRoot 内的相对路径；越界或不存在返回 false。 */
  const sendFile = async (relative: string, reply: FastifyReply): Promise<boolean> => {
    const target = path.resolve(rootDir, relative);
    if (target !== rootDir && !target.startsWith(rootDir + path.sep)) return false;
    try {
      const info = await stat(target);
      if (!info.isFile()) return false;
      const content = await readFile(target);
      reply
        .header(
          'Cache-Control',
          target === indexPath ? 'no-cache' : 'public, max-age=31536000, immutable',
        )
        .type(contentTypeOf(target))
        .send(content);
      return true;
    } catch {
      return false;
    }
  };

  app.get('/', async (_request: FastifyRequest, reply) => sendIndex(reply));

  app.get('/assets/*', async (request: FastifyRequest, reply) => {
    const wildcard = (request.params as { '*'?: string })['*'] ?? '';
    if (wildcard && (await sendFile(path.join('assets', wildcard), reply))) return;
    return reply.code(404).send({
      ok: false,
      error: { code: 'INVALID_COMMAND', message: '静态资源不存在' },
    });
  });

  app.setNotFoundHandler(async (request: FastifyRequest, reply) => {
    const pathname = (request.raw.url ?? '/').split('?')[0] ?? '/';
    if (request.method === 'GET' && !isApiPath(pathname) && !isSocketPath(pathname)) {
      // 根级静态文件（favicon 等）优先，找不到才回 index。
      if (pathname !== '/' && (await sendFile(pathname.replace(/^\/+/, ''), reply))) return;
      if (!path.extname(pathname)) return sendIndex(reply);
    }
    return reply.code(404).send({
      ok: false,
      error: { code: 'INVALID_COMMAND', message: '接口不存在' },
    });
  });

  return true;
}
