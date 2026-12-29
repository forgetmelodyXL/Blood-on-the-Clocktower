#!/usr/bin/env node
/**
 * 便携版 PostgreSQL 16 开发数据库（§3.8）。
 *
 * 用法：
 *   node infra/scripts/dev-db.mjs start | stop | status | reset
 *
 * 约束：纯 Node 实现（不依赖 bash / shell 链式语法），路径一律 path.join，
 * Windows / macOS / Linux 通用；数据目录固定在仓库内 `.dev/`（已 gitignore）。
 * 端口默认 55432，避开本机可能已存在的 5432。
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const DEV_DIR = path.join(ROOT, '.dev');
const PG_DIR = path.join(DEV_DIR, 'pg');
const DATA_DIR = path.join(DEV_DIR, 'pgdata');
const LOG_FILE = path.join(DEV_DIR, 'pg.log');
const ENV_FILE = path.join(ROOT, '.env.development');
const MANIFEST = JSON.parse(await readFile(new URL('./pg-manifest.json', import.meta.url), 'utf8'));

const PORT = Number(process.env.DEV_DB_PORT ?? 55432);
const USER = 'postgres';
const PASSWORD = 'dev';
const DATABASE = 'botc';
const DATABASE_URL = `postgresql://${USER}:${PASSWORD}@localhost:${PORT}/${DATABASE}`;

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

function log(message) {
  process.stdout.write(`[dev-db] ${message}\n`);
}

function fail(message) {
  process.stderr.write(`[dev-db] ${message}\n`);
  process.exit(1);
}

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** 端口探测：占用时给明确提示，而不是让 api 抛 EADDRINUSE 堆栈。 */
export function portInUse(port = PORT) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** 二进制目录：优先 DEV_PG_BIN（已装 PG 16 的机器/CI），否则 Windows 便携版。 */
async function resolveBinDir() {
  if (process.env.DEV_PG_BIN) {
    const dir = path.resolve(process.env.DEV_PG_BIN);
    if (!(await exists(path.join(dir, exe('pg_ctl'))))) {
      fail(`DEV_PG_BIN=${dir} 里找不到 pg_ctl`);
    }
    return dir;
  }
  if (process.platform === 'win32') return downloadPortable();
  fail(
    [
      '当前平台不是 Windows，且未设置 DEV_PG_BIN。',
      '请安装 PostgreSQL 16 后设置 DEV_PG_BIN=/path/to/postgres/bin，',
      '或使用 `pnpm dev:db` 的 Windows 便携版流程（本地开发机是 Windows）。',
    ].join(''),
  );
}

function sha256(file) {
  return createHash('sha256').update(file).digest('hex');
}

/** 官方 EDB 二进制 zip 解压后多一层 pgsql\：两种布局都认。 */
async function portableBinDir() {
  for (const dir of [path.join(PG_DIR, 'bin'), path.join(PG_DIR, 'pgsql', 'bin')]) {
    if (await exists(path.join(dir, exe('pg_ctl')))) return dir;
  }
  return null;
}

async function downloadPortable() {
  const cached = await portableBinDir();
  if (cached) return cached;

  await mkdir(PG_DIR, { recursive: true });
  const archive = path.join(PG_DIR, `postgres-${MANIFEST.version}.zip`);
  if (!(await exists(archive))) {
    log(`首次运行：下载 PostgreSQL ${MANIFEST.version} 便携版（约 300MB，只下一次）…`);
    const response = await fetch(MANIFEST.url);
    if (!response.ok || !response.body) fail(`下载失败：HTTP ${response.status}`);
    await new Promise((resolve, reject) => {
      const sink = createWriteStream(archive);
      response.body.pipeTo(
        new WritableStream({
          write(chunk) {
            sink.write(chunk);
          },
          close() {
            sink.end(resolve);
          },
          abort(reason) {
            sink.destroy();
            reject(reason instanceof Error ? reason : new Error(String(reason)));
          },
        }),
      );
    });
  }

  const digest = sha256(await readFile(archive));
  if (!MANIFEST.sha256) {
    // 首次拉取没有可比对的哈希：记录到 manifest（TOFU），提示提交以免下次静默换包。
    const manifestPath = new URL('./pg-manifest.json', import.meta.url);
    const next = { ...MANIFEST, sha256: digest };
    await writeFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    log(`已记录 sha256=${digest} 到 infra/scripts/pg-manifest.json，请提交`);
  } else if (digest !== MANIFEST.sha256) {
    await rm(archive, { force: true });
    fail(`sha256 不匹配：期望 ${MANIFEST.sha256}，实际 ${digest}（已删除下载包）`);
  }

  const { default: extract } = await import('extract-zip');
  log('解压便携版 PostgreSQL…');
  await extract(archive, { dir: PG_DIR });
  const binDir = await portableBinDir();
  if (!binDir) {
    fail(
      `解压后找不到 pg_ctl：${path.join(PG_DIR, 'bin')} 或 ${path.join(PG_DIR, 'pgsql', 'bin')}`,
    );
  }
  return binDir;
}

function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    ...options,
  });
  if (result.status !== 0) {
    const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    fail(`${path.basename(bin)} ${args.join(' ')} 失败：${detail || `exit ${result.status}`}`);
  }
  return result.stdout ?? '';
}

async function ensureInit(binDir) {
  if (await exists(path.join(DATA_DIR, 'PG_VERSION'))) return;
  log(`初始化数据目录 ${DATA_DIR}`);
  await mkdir(DATA_DIR, { recursive: true });
  const pwfile = path.join(DEV_DIR, 'pg-password.txt');
  await writeFile(pwfile, `${PASSWORD}\n`, 'utf8');
  try {
    run(path.join(binDir, exe('initdb')), [
      '-D',
      DATA_DIR,
      '-U',
      USER,
      `--pwfile=${pwfile}`,
      '--auth-local=trust',
      '--auth-host=scram-sha-256',
      '--encoding=UTF8',
      '--no-locale',
    ]);
  } finally {
    await rm(pwfile, { force: true });
  }
}

function isRunning(binDir) {
  const result = spawnSync(path.join(binDir, exe('pg_ctl')), ['-D', DATA_DIR, 'status'], {
    stdio: 'ignore',
  });
  return result.status === 0;
}

async function waitForPort(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portInUse(PORT)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function writeEnvFile() {
  const body = [
    '# 由 `pnpm dev:db start` 生成：便携版 PostgreSQL 16（端口 55432）。',
    `DATABASE_URL=${DATABASE_URL}`,
    '',
  ].join('\n');
  await writeFile(ENV_FILE, body, 'utf8');
}

/**
 * 建库不依赖 psql：官方 Windows 便携版带 psql，但精简发行版常常没有客户端工具。
 * 用 `postgres --single` 直接跑一条 SQL，效果等价且少一个外部依赖。
 */
async function ensureDatabase(binDir) {
  const result = spawnSync(
    path.join(binDir, exe('postgres')),
    ['--single', '-D', DATA_DIR, 'postgres'],
    { input: `CREATE DATABASE ${DATABASE};\n`, encoding: 'utf8' },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0 && !/already exists/i.test(output)) {
    fail(`创建数据库失败：${output.trim()}`);
  }
}

async function start() {
  const binDir = await resolveBinDir();
  await mkdir(DEV_DIR, { recursive: true });
  await ensureInit(binDir);
  if (!isRunning(binDir)) await ensureDatabase(binDir);
  if (isRunning(binDir)) {
    log(`PostgreSQL 已在运行（端口 ${PORT}）`);
  } else {
    if (await portInUse(PORT)) {
      fail(`端口 ${PORT} 已被占用：请先关闭占用进程，或设置 DEV_DB_PORT 换端口`);
    }
    log(`启动 PostgreSQL（端口 ${PORT}，数据目录 .dev/pgdata）`);
    run(path.join(binDir, exe('pg_ctl')), [
      '-D',
      DATA_DIR,
      '-l',
      LOG_FILE,
      '-o',
      `-p ${PORT} -c listen_addresses=127.0.0.1`,
      '-w',
      'start',
    ]);
  }
  if (!(await waitForPort())) fail(`端口 ${PORT} 未在 15 秒内就绪，请查看 .dev/pg.log`);
  await writeEnvFile();
  log(`就绪：${DATABASE_URL}`);
}

async function stop() {
  const binDir = await resolveBinDir();
  if (!isRunning(binDir)) {
    log('PostgreSQL 未运行');
    return;
  }
  run(path.join(binDir, exe('pg_ctl')), ['-D', DATA_DIR, 'stop', '-m', 'fast', '-w']);
  log('已停止');
}

async function status() {
  const binDir = await resolveBinDir();
  const running = isRunning(binDir);
  log(`数据目录：${DATA_DIR}`);
  log(`端口 ${PORT}：${(await portInUse(PORT)) ? '占用（应是本项目的实例）' : '空闲'}`);
  log(`pg_ctl 状态：${running ? 'running' : 'stopped'}`);
  if (running) log(`连接串：${DATABASE_URL}`);
  if (!running) process.exitCode = 1;
}

async function reset() {
  await stop().catch(() => undefined);
  log('删除数据目录并重建');
  await rm(DATA_DIR, { recursive: true, force: true });
  await start();
}

const command = process.argv[2] ?? 'start';
const actions = { start, stop, status, reset };
const action = actions[command];
if (!action) fail(`未知命令 ${command}，可用：start | stop | status | reset`);
await action();
