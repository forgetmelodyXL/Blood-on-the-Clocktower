#!/usr/bin/env node
/**
 * `pnpm dev` 入口（§3.8）：先确保便携版数据库就绪，再用 concurrently 起 api + web。
 * 用 Node 串起来而不是 `&&`，Windows / macOS / Linux 一致。
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const ENV_FILE = path.join(ROOT, '.env.development');
const isWindows = process.platform === 'win32';

function parseEnvFile(body) {
  const env = {};
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    env[line.slice(0, index)] = line.slice(index + 1);
  }
  return env;
}

const db = spawnSync(process.execPath, [path.join(ROOT, 'infra/scripts/dev-db.mjs'), 'start'], {
  cwd: ROOT,
  stdio: 'inherit',
});
if (db.status !== 0) {
  process.stderr.write('[dev] 数据库启动失败，已中止\n');
  process.exit(db.status ?? 1);
}

let fileEnv = {};
try {
  fileEnv = parseEnvFile(await readFile(ENV_FILE, 'utf8'));
} catch {
  // 没有 .env.development 时依赖 dev-db 的默认连接串
}

const child = spawn(
  isWindows ? 'pnpm.cmd' : 'pnpm',
  [
    'exec',
    'concurrently',
    '-k',
    '-n',
    'api,web',
    '-c',
    'cyan,magenta',
    'pnpm --filter @botc/api dev',
    'pnpm --filter @botc/web dev',
  ],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...fileEnv, ...process.env },
    shell: isWindows,
  },
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code) => process.exit(code ?? 0));
