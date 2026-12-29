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
import { createWriteStream, readFileSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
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

/** 启动/停止/等待端口的超时（秒），可用 DEV_PG_START_TIMEOUT 覆盖；慢盘或杀软扫描时调大。 */
const START_TIMEOUT_S = Number(process.env.DEV_PG_START_TIMEOUT ?? 60) || 60;
const START_TIMEOUT_MS = START_TIMEOUT_S * 1000;
/** 下载便携版时的最长静默时间（毫秒）：网络卡死时报错重试，而不是无限等。 */
const DOWNLOAD_IDLE_MS = 60_000;

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

function log(message) {
  process.stdout.write(`[dev-db] ${message}\n`);
}

function fail(message) {
  process.stderr.write(`[dev-db] ${message}\n`);
  process.exit(1);
}

/** 打印 .dev/pg.log 末尾若干行：启动失败时把根因直接摆到终端上。 */
function printLogTail(lines = 30) {
  let body;
  try {
    body = readFileSync(LOG_FILE, 'utf8');
  } catch {
    process.stderr.write(`[dev-db] 没有找到日志 ${LOG_FILE}\n`);
    return;
  }
  const rows = body.trimEnd().split(/\r?\n/);
  const tail = rows.slice(-lines);
  process.stderr.write(`[dev-db] ${LOG_FILE} 最后 ${tail.length} 行：\n`);
  process.stderr.write(`${tail.join('\n')}\n`);
}

/** 超时兜底必须按进程树杀：Windows 上 postgres 是 pg_ctl 的子进程，只杀父进程会留后台实例。 */
function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
      stdio: 'ignore',
      timeout: 10_000,
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // 进程可能已经退出
  }
}

/**
 * 异步执行并把 stdout/stderr 追加进 .dev/pg.log（要求：pg_ctl 输出必须落到日志）。
 *
 * 不用 spawnSync + pipe：Windows 上 postgres 会继承 pg_ctl 的管道句柄，
 * pg_ctl 早已退出但管道不关闭，spawnSync 会永久等待 EOF —— 这就是"卡在
 * 启动 PostgreSQL 不动"的根因。改用文件句柄 + 硬超时，句柄继承不再影响等待。
 */
async function runLogged(bin, args, timeoutMs) {
  const handle = await open(LOG_FILE, 'a');
  try {
    return await new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      const child = spawn(bin, args, {
        stdio: ['ignore', handle.fd, handle.fd],
        windowsHide: true,
      });
      child.once('error', (error) => finish({ code: null, timedOut: false, error }));
      child.once('exit', (code) => finish({ code, timedOut: false, error: null }));
      timer = setTimeout(() => {
        killTree(child.pid);
        finish({ code: null, timedOut: true, error: null });
      }, timeoutMs);
    });
  } finally {
    await handle.close();
  }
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
    const controller = new AbortController();
    let lastChunkAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastChunkAt > DOWNLOAD_IDLE_MS) {
        controller.abort(new Error(`${Math.round(DOWNLOAD_IDLE_MS / 1000)} 秒没有收到数据`));
      }
    }, 5_000);
    try {
      const response = await fetch(MANIFEST.url, { signal: controller.signal });
      if (!response.ok || !response.body) fail(`下载失败：HTTP ${response.status}`);
      await new Promise((resolve, reject) => {
        const sink = createWriteStream(archive);
        response.body.pipeTo(
          new WritableStream({
            write(chunk) {
              lastChunkAt = Date.now();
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
          { signal: controller.signal },
        );
      });
    } catch (error) {
      await rm(archive, { force: true });
      fail(
        `下载中断：${error instanceof Error ? error.message : String(error)}（可重试；已删除残留压缩包）`,
      );
    } finally {
      clearInterval(watchdog);
    }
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
    timeout: 120_000,
    windowsHide: true,
    ...options,
  });
  if (result.error) fail(`${path.basename(bin)} 执行失败：${result.error.message}`);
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
    timeout: 15_000,
    windowsHide: true,
  });
  return result.status === 0;
}

async function waitForPort(timeoutMs = START_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portInUse(PORT)) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/**
 * 只改 DATABASE_URL 一行，其余键原样保留。
 *
 * 早期实现每次都整篇重写 .env.development（只留 DATABASE_URL），用户写在里面的
 * ENABLE_TEST_BOTS / BOT_LATENCY 会被冲掉：`/api/config` 因此恒为 testBots=false，
 * 建房页的「测试房间」勾选框永远灰着、房内也补不了机器人。
 */
async function writeEnvFile() {
  const assignment = `DATABASE_URL=${DATABASE_URL}`;
  let body = null;
  try {
    body = await readFile(ENV_FILE, 'utf8');
  } catch {
    // 首次运行没有文件：下面按默认头 + DATABASE_URL 生成
  }
  const lines = (body ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  let replaced = false;
  const merged = lines.flatMap((line) => {
    const trimmed = line.trim();
    const eq = trimmed.indexOf('=');
    if (!trimmed.startsWith('#') && eq > 0 && trimmed.slice(0, eq).trim() === 'DATABASE_URL') {
      replaced = true;
      return [assignment];
    }
    return [line];
  });
  if (!replaced) merged.push(assignment);
  const text = `${merged.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')}\n`;
  await writeFile(
    ENV_FILE,
    body === null
      ? `# 由 \`pnpm dev:db start\` 生成：只维护 DATABASE_URL 一行，其它键不会被覆盖。\n${text}`
      : text,
    'utf8',
  );
}

/**
 * 建库不依赖 psql：官方 Windows 便携版带 psql，但精简发行版常常没有客户端工具。
 * 用 `postgres --single` 直接跑一条 SQL，效果等价且少一个外部依赖。
 */
async function ensureDatabase(binDir) {
  // stdin 用 SQL 文件句柄而不是控制台/长连接管道：文件读完即 EOF，
  // postgres --single 不可能卡在等 stdin；也不用 stdio:'ignore'
  // （ignore 在 Windows 上是 NUL，SQL 会直接丢失）。
  const sqlFile = path.join(DEV_DIR, 'create-db.sql');
  await writeFile(sqlFile, `CREATE DATABASE ${DATABASE};\n`, 'utf8');
  const handle = await open(sqlFile, 'r');
  try {
    const result = spawnSync(
      path.join(binDir, exe('postgres')),
      ['--single', '-D', DATA_DIR, 'postgres'],
      {
        stdio: [handle.fd, 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 60_000,
        windowsHide: true,
      },
    );
    if (result.error) fail(`postgres --single 执行失败：${result.error.message}`);
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    if (result.status !== 0 && !/already exists/i.test(output)) {
      fail(`创建数据库失败：${output.trim()}`);
    }
  } finally {
    await handle.close();
    await rm(sqlFile, { force: true });
  }
}

async function start() {
  const binDir = await resolveBinDir();
  await mkdir(DEV_DIR, { recursive: true });
  await ensureInit(binDir);

  const running = isRunning(binDir);
  // 启动前先确认端口：本机别的实例占着 55432 时，直接给可读提示，不要硬起。
  if (!running && (await portInUse(PORT))) {
    fail(
      `端口 ${PORT} 已被占用：先确认并结束占用进程（netstat -ano | findstr :${PORT}），或将 DEV_DB_PORT 换成空闲端口`,
    );
  }
  if (!running) await ensureDatabase(binDir);

  if (running) {
    log(`PostgreSQL 已在运行（端口 ${PORT}）`);
  } else {
    log(`启动 PostgreSQL（端口 ${PORT}，数据目录 .dev/pgdata，超时 ${START_TIMEOUT_S} 秒）`);
    const result = await runLogged(
      path.join(binDir, exe('pg_ctl')),
      [
        '-D',
        DATA_DIR,
        '-l',
        LOG_FILE,
        '-o',
        `-p ${PORT} -c listen_addresses=127.0.0.1`,
        '-w',
        '-t',
        String(Math.max(5, START_TIMEOUT_S - 5)),
        'start',
      ],
      START_TIMEOUT_MS,
    );
    if (result.timedOut) {
      printLogTail();
      fail(
        `pg_ctl start 超过 ${START_TIMEOUT_S} 秒未返回，已强制结束进程树；可设置 DEV_PG_START_TIMEOUT 放宽`,
      );
    }
    if (result.error) {
      printLogTail();
      fail(`pg_ctl start 无法执行：${result.error.message}`);
    }
    if (result.code !== 0) {
      printLogTail();
      fail(`pg_ctl start 失败（exit ${result.code}），请按上面的日志排查`);
    }
    log('pg_ctl 已返回，等待端口就绪…');
  }

  if (!(await waitForPort())) {
    printLogTail();
    fail(`端口 ${PORT} 在 ${START_TIMEOUT_S} 秒内未就绪`);
  }
  log('数据库已就绪');
  await writeEnvFile();
  log(`就绪：${DATABASE_URL}`);
}

async function stop() {
  const binDir = await resolveBinDir();
  if (!isRunning(binDir)) {
    log('PostgreSQL 未运行');
    return;
  }
  await mkdir(DEV_DIR, { recursive: true });
  const result = await runLogged(
    path.join(binDir, exe('pg_ctl')),
    ['-D', DATA_DIR, 'stop', '-m', 'fast', '-w', '-t', String(Math.max(5, START_TIMEOUT_S - 5))],
    START_TIMEOUT_MS,
  );
  if (result.timedOut || result.error || result.code !== 0) {
    printLogTail();
    fail(
      `pg_ctl stop 未成功（timedOut=${Boolean(result.timedOut)}, exit=${result.code ?? 'n/a'}${result.error ? `, ${result.error.message}` : ''}）`,
    );
  }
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
