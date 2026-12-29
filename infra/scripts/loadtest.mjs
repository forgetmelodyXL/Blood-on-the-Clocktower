#!/usr/bin/env node
/**
 * M8 压测：机器人填座跑 N 局并发。
 *
 * 只走公开 HTTP 通路（与真人客户端同一套命令/投影），不直连数据库、不改状态。
 * 每局：1 名说书人创建测试房间 → 机器人填座 → 1 名游客入座 → 发牌 →
 * 夜晚逐步行进 → 白天 → 游客提名 → 机器人在投票阶段自动投票 → 结算 → 处决。
 *
 * 用法：
 *   node infra/scripts/loadtest.mjs --games=50 --bots=8 \
 *     --base=http://127.0.0.1:3000 --out=/tmp/loadtest.json
 *
 * 目标进程需带 `ENABLE_TEST_BOTS=true`（测试房间）与 `BOT_LATENCY=0`（满速）。
 */
import { readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith('--'))
    .map((item) => {
      const [key, value] = item.slice(2).split('=');
      return [key, value ?? 'true'];
    }),
);

const BASE = argv.base ?? 'http://127.0.0.1:3000';
const GAMES = Number(argv.games ?? 50);
const BOTS = Number(argv.bots ?? 8);
const OUT = argv.out ?? 'loadtest-result.json';
const USER = argv.username ?? 'load_st';
const PASS = argv.password ?? 'load-pass-1';
const CLK_TCK = 100;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, { method = 'GET', body, cookie } = {}) {
  const started = performance.now();
  let status = 0;
  let data = null;
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    status = response.status;
    const setCookie = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie');
    const text = await response.text();
    data = text ? JSON.parse(text) : null;
    return {
      status,
      data,
      ms: performance.now() - started,
      cookie: setCookie ? setCookie.split(';')[0] : undefined,
    };
  } catch (error) {
    return {
      status,
      data: { error: { code: 'NETWORK', message: String(error) } },
      ms: performance.now() - started,
    };
  }
}

const samples = [];
const failures = [];

function record(kind, result) {
  const ok = result.status === 200 && result.data?.ok !== false;
  samples.push({ kind, ms: result.ms, ok });
  if (!ok) {
    failures.push({
      kind,
      status: result.status,
      code: result.data?.error?.code ?? 'UNKNOWN',
      message: result.data?.error?.message ?? '',
    });
  }
  return ok;
}

let commandSeq = 0;
function command(type, payload = {}) {
  commandSeq += 1;
  return { id: `load-${commandSeq}-${Math.random().toString(36).slice(2, 8)}`, type, payload };
}

async function login() {
  const loginResult = await request('/api/auth/login', {
    method: 'POST',
    body: { username: USER, password: PASS },
  });
  if (loginResult.status === 200) return loginResult.cookie;
  const register = await request('/api/auth/register', {
    method: 'POST',
    body: { username: USER, password: PASS, nickname: 'LOAD_ST' },
  });
  if (register.status !== 200) {
    throw new Error(
      `登录/注册失败（${register.status}）：${JSON.stringify(register.data)}\n` +
        '若触发注册限流，请先重启 API 或换 --username/--password。',
    );
  }
  return register.cookie;
}

async function playGame(index, stCookie) {
  const create = await request('/api/games', {
    method: 'POST',
    cookie: stCookie,
    body: { nickname: `LOAD_ST`, isTest: true },
  });
  if (!record('game.create', create)) return;
  const { gameId, roomCode } = create.data;

  const guest = await request('/api/session', {
    method: 'POST',
    body: { nickname: `P${index}` },
  });
  if (guest.status !== 200) return record('session', guest);

  for (let seat = 1; seat <= BOTS; seat += 1) {
    const added = await request(`/api/games/${gameId}/commands`, {
      method: 'POST',
      cookie: stCookie,
      body: command('test.bot.add', { seat }),
    });
    record('test.bot.add', added);
  }

  record(
    'join',
    await request(`/api/games/${roomCode}/join`, {
      method: 'POST',
      cookie: guest.cookie,
      body: { nickname: `P${index}` },
    }),
  );
  record(
    'seat.take',
    await request(`/api/games/${gameId}/seat`, {
      method: 'POST',
      cookie: guest.cookie,
      body: { seat: BOTS + 1 },
    }),
  );

  let phase = '';
  const deal = await request(`/api/games/${gameId}/commands`, {
    method: 'POST',
    cookie: stCookie,
    body: command('game.deal'),
  });
  if (record('game.deal', deal)) phase = deal.data.view?.phase ?? '';

  for (let step = 0; step < 24 && phase === 'night'; step += 1) {
    const advanced = await request(`/api/games/${gameId}/commands`, {
      method: 'POST',
      cookie: stCookie,
      body: command('phase.advance'),
    });
    if (!record('night.next', advanced)) return;
    phase = advanced.data.view?.phase ?? '';
  }
  for (const target of ['day', 'nomination']) {
    if (phase === target) break;
    const advanced = await request(`/api/games/${gameId}/commands`, {
      method: 'POST',
      cookie: stCookie,
      body: command('phase.advance'),
    });
    if (!record('phase.advance', advanced)) return;
    phase = advanced.data.view?.phase ?? '';
  }

  for (let i = 0; i < 3; i += 1) {
    record(
      'chat.send',
      await request(`/api/games/${gameId}/commands`, {
        method: 'POST',
        cookie: guest.cookie,
        body: command('chat.send', { channel: 'public', text: `压测消息 ${index}-${i}` }),
      }),
    );
  }

  const nominated = await request(`/api/games/${gameId}/commands`, {
    method: 'POST',
    cookie: guest.cookie,
    body: command('nomination.make', { nominee: 2 }),
  });
  if (!record('nomination.make', nominated)) return;
  phase = nominated.data.view?.phase ?? '';

  if (phase === 'voting') {
    // 机器人在投票阶段自动投票（BOT_LATENCY=0），留一拍让广播与命令落地。
    await sleep(300);
    record(
      'vote.resolve',
      await request(`/api/games/${gameId}/commands`, {
        method: 'POST',
        cookie: stCookie,
        body: command('vote.resolve'),
      }),
    );
  }
  record(
    'phase.advance',
    await request(`/api/games/${gameId}/commands`, {
      method: 'POST',
      cookie: stCookie,
      body: command('phase.advance'),
    }),
  );
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

function findApiPids() {
  const pids = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const cmdline = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ');
      if (!cmdline.includes('src/index.ts')) continue;
      const cwd = readlinkSync(`/proc/${name}/cwd`);
      if (!cwd.endsWith('/apps/api')) continue;
      pids.push(Number(name));
    } catch {
      // 进程已退出或无权读取
    }
  }
  return pids;
}

function statOf(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ');
    const utime = Number(fields[13]);
    const stime = Number(fields[14]);
    const rssPages = Number(fields[23]);
    return { ticks: utime + stime, rss: rssPages * 4096 };
  } catch {
    return null;
  }
}

function pgPid() {
  try {
    const raw = readFileSync(join(process.cwd(), '.dev/pgdata/postmaster.pid'), 'utf8');
    return Number(raw.split('\n')[0]);
  } catch {
    return null;
  }
}

async function main() {
  const health = await request('/healthz');
  if (health.status !== 200) throw new Error(`API 不可用：${BASE} ${health.status}`);

  const stCookie = await login();
  const apiPids = findApiPids();
  const pg = pgPid();

  const startedAt = Date.now();
  const startCpu = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.ticks ?? 0), 0);
  const startRss = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.rss ?? 0), 0);
  const startPg = pg ? (statOf(pg)?.rss ?? 0) : 0;

  let peakCpuCores = 0;
  let lastCpu = startCpu;
  let lastTick = Date.now();
  let peakApiRss = startRss;
  let peakPgRss = startPg;
  let samplesCount = 0;
  const sampler = setInterval(() => {
    const now = Date.now();
    const cpu = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.ticks ?? 0), 0);
    const rss = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.rss ?? 0), 0);
    const pgRss = pg ? (statOf(pg)?.rss ?? 0) : 0;
    const windowSeconds = Math.max(0.01, (now - lastTick) / 1000);
    peakCpuCores = Math.max(peakCpuCores, (cpu - lastCpu) / CLK_TCK / windowSeconds);
    lastCpu = cpu;
    lastTick = now;
    peakApiRss = Math.max(peakApiRss, rss);
    peakPgRss = Math.max(peakPgRss, pgRss);
    samplesCount += 1;
  }, 200);
  sampler.unref?.();

  const order = Array.from({ length: GAMES }, (_, i) => i);
  await Promise.all(order.map((index) => playGame(index, stCookie)));

  clearInterval(sampler);
  const durationMs = Date.now() - startedAt;
  const endCpu = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.ticks ?? 0), 0);
  const endRss = apiPids.reduce((sum, pid) => sum + (statOf(pid)?.rss ?? 0), 0);
  const endPg = pg ? (statOf(pg)?.rss ?? 0) : 0;
  const cpuCores = (endCpu - startCpu) / CLK_TCK / (durationMs / 1000);

  const latencies = samples.map((item) => item.ms);
  const byKind = {};
  for (const sample of samples) {
    byKind[sample.kind] ??= { count: 0, failed: 0, ms: [] };
    byKind[sample.kind].count += 1;
    if (!sample.ok) byKind[sample.kind].failed += 1;
    byKind[sample.kind].ms.push(sample.ms);
  }
  for (const value of Object.values(byKind)) {
    value.p95 = Number(percentile(value.ms, 95).toFixed(2));
    value.mean = Number((value.ms.reduce((a, b) => a + b, 0) / value.ms.length).toFixed(2));
    delete value.ms;
  }
  const failureCodes = {};
  for (const failure of failures) {
    failureCodes[failure.code] = (failureCodes[failure.code] ?? 0) + 1;
  }

  const summary = {
    target: BASE,
    games: GAMES,
    botsPerGame: BOTS,
    onlineSeats: GAMES * (BOTS + 1),
    durationMs,
    commands: samples.length,
    rejected: failures.length,
    rejectionRate: samples.length ? Number((failures.length / samples.length).toFixed(4)) : 0,
    latency: {
      p50: Number(percentile(latencies, 50).toFixed(2)),
      p95: Number(percentile(latencies, 95).toFixed(2)),
      p99: Number(percentile(latencies, 99).toFixed(2)),
      max: Number((latencies.length ? Math.max(...latencies) : 0).toFixed(2)),
    },
    byKind,
    failureCodes,
    resources: {
      apiPids,
      pgPid: pg,
      samples: samplesCount,
      cpuCoresAvg: Number(cpuCores.toFixed(3)),
      cpuCoresPeak: Number(peakCpuCores.toFixed(3)),
      apiRssStartMb: Number((startRss / 1048576).toFixed(1)),
      apiRssPeakMb: Number((peakApiRss / 1048576).toFixed(1)),
      apiRssEndMb: Number((endRss / 1048576).toFixed(1)),
      pgRssStartMb: Number((startPg / 1048576).toFixed(1)),
      pgRssPeakMb: Number((peakPgRss / 1048576).toFixed(1)),
      pgRssEndMb: Number((endPg / 1048576).toFixed(1)),
    },
    failures: failures.slice(0, 50),
  };

  writeFileSync(OUT, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.latency.p95 >= 200) {
    console.error(`p95 ${summary.latency.p95}ms 未达到 2C4G 的 200ms 目标`);
    process.exitCode = 1;
  }
}

await main();
