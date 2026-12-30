import { randomUUID } from 'node:crypto';
import {
  channelIdKey,
  officialRatio,
  parseCommand,
  type EngineError,
  type GameEvent,
  type GameReview,
  type GameSettings,
  type ChatMessage,
  type GameTruth,
  type GameView,
  type LogEntry,
  type LogPage,
  type LogQuery,
  type Phase,
  type Viewer,
} from '@botc/contracts';
import {
  apply,
  assertLogSafe,
  buildReview,
  canReadLog,
  encodeLogCursor,
  logContextOf,
  logSourcePositions,
  matchesQuery,
  planChannels,
  project,
  projectChatRow,
  projectEventRow,
  sortLogEntries,
  createGame,
  replayEvents,
  type LogContext,
  type ProjectContext,
} from '@botc/engine';
import { tbScript, toScriptRules } from '@botc/content';
import type {
  GamePersistence,
  GameSnapshot,
  RoomListQuery,
  RoomRecord,
  ScriptPersistence,
  StoredScript,
} from './db/types';

export interface SessionUser {
  userId: string;
  nickname: string;
}

export type CommandOutcome =
  | { ok: true; seq: number; view: GameView; events: GameEvent[] }
  | { ok: false; error: EngineError };

export type CreateOutcome =
  { ok: true; state: GameTruth; events: GameEvent[] } | { ok: false; error: EngineError };

interface StoredGame {
  state: GameTruth;
  /** 已提交命令的本地幂等缓存；数据库 `commands` 表负责跨重启去重。 */
  seen: Map<string, { at: number; seq: number }>;
  script: ReturnType<typeof toScriptRules>;
  /** 房间口令哈希（§2.17.4）：只在服务端内存与 `games.password_hash` 列里。 */
  passwordHash: string | null;
}

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SCRIPT_ID = 'tb';
const SEAT_COUNT = 15;
const DEDUPE_TTL_MS = 5 * 60 * 1000;

function roomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

function statusOf(state: GameTruth) {
  if (state.phase === 'ended') return 'ended' as const;
  if (state.phase === 'lobby') return 'lobby' as const;
  return 'playing' as const;
}

/**
 * 剧本是否撑得起某个上限人数（§2.17）：只比阵营角色池是否够用，
 * 具体配比与 setup 位移留到发牌时由 `validateComposition` 判定。
 */
function scriptSupports(rules: StoredGame['script'], players: number): boolean {
  const ratio = rules.setupRatios.find((row) => row.players === players) ?? officialRatio(players);
  if (!ratio) return false;
  const count = (team: string) => rules.roles.filter((role) => role.team === team).length;
  return (
    count('townsfolk') >= ratio.townsfolk &&
    count('outsider') >= ratio.outsider &&
    count('minion') >= ratio.minion &&
    count('demon') >= ratio.demon
  );
}

export interface GameStoreOptions {
  games: GamePersistence;
  scripts: ScriptPersistence;
  /** 仅在事务提交成功后调用；失败路径绝不触发，保证"先落库后广播"。 */
  onCommitted?: (gameId: string, events: GameEvent[]) => void;
  /** 内存 presence（不落库、不写事件）；快照里的 `seats[].connected` 由它现算。 */
  presence?: { isConnected: (gameId: string, seat: number) => boolean };
  now?: () => number;
  random?: () => number;
  ids?: () => string;
  logger?: Pick<Console, 'error'>;
  /** 管理员开关 `ALLOW_GLOBAL_SCRIPTS`（D20）：关闭时共享剧本也不可见，默认关。 */
  allowGlobalScripts?: boolean;
}

/** 单写者游戏 Actor：内存态 + Postgres 事件日志（§2.7）。 */
export class GameStore {
  private readonly games = new Map<string, StoredGame>();
  private readonly byCode = new Map<string, string>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly loading = new Map<string, Promise<StoredGame | null>>();
  private readonly scripts = new Map<
    string,
    { stored: StoredScript; rules: StoredGame['script'] }
  >();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly ids: () => string;
  private readonly logger: Pick<Console, 'error'>;

  constructor(private readonly options: GameStoreOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.ids = options.ids ?? randomUUID;
    this.logger = options.logger ?? console;
  }

  /** 共享剧本是否对所有房间可见（D20）。 */
  private get allowShared(): boolean {
    return this.options.allowGlobalScripts === true;
  }

  /** 启动时种子内置剧本，并扫描未结束对局按事件重放恢复 Actor（§2.7）。 */
  async init(): Promise<void> {
    const stored = await this.options.scripts.ensureBuiltin(tbScript);
    this.scripts.set(stored.id, { stored, rules: toScriptRules(stored.definition) });
    const active = await this.options.games.list(false);
    for (const record of active) {
      try {
        await this.restore(record);
      } catch (error) {
        this.logger.error(`对局 ${record.id} 重放失败，跳过恢复`, error);
      }
    }
  }

  private async scriptFor(versionId: string) {
    const cached = this.scripts.get(versionId);
    if (cached) return cached;
    const stored = await this.options.scripts.getVersion(versionId);
    if (!stored) return null;
    const entry = { stored, rules: toScriptRules(stored.definition) };
    this.scripts.set(versionId, entry);
    return entry;
  }

  private install(
    record: GameSnapshot,
    state: GameTruth,
    script: StoredGame['script'],
  ): StoredGame {
    const live: StoredGame = {
      state,
      seen: new Map(),
      script,
      passwordHash: record.passwordHash,
    };
    this.games.set(record.id, live);
    this.byCode.set(record.roomCode.toUpperCase(), record.id);
    return live;
  }

  private async restore(record: GameSnapshot): Promise<StoredGame> {
    const script = await this.scriptFor(record.scriptVersionId);
    if (!script) throw new Error(`剧本版本不存在: ${record.scriptVersionId}`);
    const events = await this.options.games.loadEvents(record.id);
    const state = replayEvents(
      {
        id: record.id,
        roomCode: record.roomCode,
        scriptId: record.scriptId,
        stUserId: record.stUserId,
        seatCount: record.seatCount,
        settings: record.settings,
      },
      events,
    );
    return this.install(record, state, script.rules);
  }

  async create(
    user: SessionUser,
    settings?: Partial<GameSettings>,
    options: { isTest?: boolean; scriptId?: string } = {},
  ): Promise<CreateOutcome> {
    const scriptId = options.scriptId ?? SCRIPT_ID;
    const stored = await this.options.scripts.latestVisible(
      scriptId,
      user.userId,
      this.allowShared,
    );
    if (!stored) {
      return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '剧本不存在' } };
    }
    const script = toScriptRules(stored.definition);
    const gameId = this.ids();
    let code = roomCode();
    while (this.byCode.has(code) || (await this.options.games.findByCode(code))) code = roomCode();

    const created = createGame(
      {
        id: gameId,
        roomCode: code,
        scriptId: stored.scriptId,
        settings,
        seatCount: SEAT_COUNT,
        isTest: options.isTest === true,
      },
      {
        now: this.now(),
        userId: user.userId,
        nickname: user.nickname,
        viewer: { kind: 'st' } as Viewer,
        ids: this.ids,
        random: this.random,
        script,
      },
    );

    const record: GameSnapshot = {
      id: gameId,
      roomCode: code,
      scriptId: stored.scriptId,
      scriptVersionId: stored.id,
      stUserId: user.userId,
      seatCount: SEAT_COUNT,
      status: 'lobby',
      phase: created.state.phase,
      day: created.state.day,
      seq: created.state.seq,
      settings: created.state.settings,
      passwordHash: null,
      isTest: created.state.isTest,
    };

    try {
      await this.options.games.insertGame(record, created.state.seats, created.events);
    } catch (error) {
      this.logger.error('建房写库失败', error);
      return { ok: false, error: { code: 'STORAGE_ERROR', message: '建房失败，请稍后重试' } };
    }

    this.scripts.set(stored.id, { stored, rules: script });
    this.install(record, created.state, script);
    this.options.onCommitted?.(gameId, created.events);
    return { ok: true, state: created.state, events: created.events };
  }

  /**
   * 大厅内换剧本（M10）。开局后一律 `SCRIPT_LOCKED`（与设置锁定同一策略），
   * 换剧本不写事件：`games.script_version_id` 就是唯一事实，重放与复盘都读它。
   */
  async setScript(
    gameId: string,
    user: SessionUser,
    scriptId: string,
  ): Promise<{ ok: true; view: GameView } | { ok: false; error: EngineError }> {
    const live = await this.ensure(gameId);
    if (!live) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    if (live.state.stUserId !== user.userId) {
      return { ok: false, error: { code: 'AUTH_FORBIDDEN', message: '只有说书人可以更换剧本' } };
    }
    if (live.state.phase !== 'lobby') {
      return { ok: false, error: { code: 'SCRIPT_LOCKED', message: '开局后不能更换剧本' } };
    }
    const stored = await this.options.scripts.latestVisible(
      scriptId,
      user.userId,
      this.allowShared,
    );
    if (!stored) {
      return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '剧本不存在或不可见' } };
    }
    const rules = toScriptRules(stored.definition);
    // 换剧本只校验"剧本撑得起当前人数上限（5–15）"，配比细节留到发牌时校验。
    if (!scriptSupports(rules, live.state.settings.maxPlayers)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_COMMAND',
          message: `该剧本不支持 ${live.state.settings.maxPlayers} 人局`,
        },
      };
    }
    try {
      await this.options.games.updateScriptVersion(gameId, stored.scriptId, stored.id);
    } catch (error) {
      this.logger.error('更换剧本写库失败', error);
      return { ok: false, error: { code: 'STORAGE_ERROR', message: '更换剧本失败，请稍后重试' } };
    }
    live.script = rules;
    live.state.scriptId = stored.scriptId;
    this.scripts.set(stored.id, { stored, rules: live.script });
    return { ok: true, view: this.projectFor(gameId, live, user.userId) };
  }

  /**
   * 设置/清除房间口令（§2.17.4）：只允许说书人在大厅操作。
   * 不写事件——口令不是对局状态，`games.password_hash` 就是唯一事实。
   */
  async setPassword(
    gameId: string,
    user: SessionUser,
    passwordHash: string | null,
  ): Promise<{ ok: true; view: GameView } | { ok: false; error: EngineError }> {
    const live = await this.ensure(gameId);
    if (!live) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    if (live.state.stUserId !== user.userId || live.state.phase !== 'lobby') {
      return { ok: false, error: { code: 'SETTINGS_LOCKED', message: '房间设置已锁定' } };
    }
    try {
      await this.options.games.setPasswordHash(gameId, passwordHash);
    } catch (error) {
      this.logger.error('房间口令写库失败', error);
      return { ok: false, error: { code: 'STORAGE_ERROR', message: '口令未保存，请重试' } };
    }
    live.passwordHash = passwordHash;
    return { ok: true, view: this.projectFor(gameId, live, user.userId) };
  }

  /** 大厅目录（§2.17）：一条聚合查询，密码哈希永不出现在返回里。 */
  async listRooms(query: RoomListQuery): Promise<RoomRecord[]> {
    return this.options.games.listRooms(query);
  }

  async roomDetail(gameId: string): Promise<RoomRecord | null> {
    return this.options.games.findRoomById(gameId);
  }

  async roomDetailByCode(roomCode: string): Promise<RoomRecord | null> {
    return this.options.games.findRoomByCode(roomCode);
  }

  get(gameId: string): GameTruth | null {
    return this.games.get(gameId)?.state ?? null;
  }

  /** 供机器人驱动读取"当前状态 + 剧本规则"，只读快照，不允许直接改状态。 */
  liveSnapshot(gameId: string): {
    state: GameTruth;
    script: ReturnType<typeof toScriptRules>;
  } | null {
    const live = this.games.get(gameId);
    return live ? { state: live.state, script: live.script } : null;
  }

  async ensure(gameId: string): Promise<StoredGame | null> {
    const live = this.games.get(gameId);
    if (live) return live;
    const pending = this.loading.get(gameId);
    if (pending) return pending;

    const task = (async () => {
      const record = await this.options.games.findById(gameId);
      if (!record) return null;
      return this.restore(record);
    })();
    this.loading.set(gameId, task);
    try {
      return await task;
    } finally {
      this.loading.delete(gameId);
    }
  }

  async ensureByCode(code: string): Promise<StoredGame | null> {
    const gameId = this.byCode.get(code.toUpperCase());
    if (gameId) return this.games.get(gameId) ?? null;
    const record = await this.options.games.findByCode(code);
    if (!record) return null;
    return this.ensure(record.id);
  }

  viewerFor(state: GameTruth, userId: string): Viewer {
    if (state.stUserId === userId) return { kind: 'st' };
    const seat = state.seats.find((item) => item.userId === userId);
    return seat ? { kind: 'player', seat: seat.index } : { kind: 'spectator' };
  }

  private projectCtx(gameId: string, live: StoredGame): ProjectContext {
    const presence = this.options.presence;
    return {
      now: this.now(),
      script: live.script,
      hasPassword: live.passwordHash !== null,
      connected: (seat) => {
        const row = live.state.seats.find((item) => item.index === seat);
        // 机器人不建 Socket，但投影里恒在线（§2.16.3）。
        if (row?.isBot) return true;
        return presence ? presence.isConnected(gameId, seat) : false;
      },
    };
  }

  private projectFor(gameId: string, live: StoredGame, userId: string): GameView {
    return project(live.state, this.viewerFor(live.state, userId), this.projectCtx(gameId, live));
  }

  async view(gameId: string, userId: string): Promise<GameView | null> {
    const live = await this.ensure(gameId);
    if (!live) return null;
    return this.projectFor(gameId, live, userId);
  }

  async viewByCode(code: string, userId: string): Promise<GameView | null> {
    const live = await this.ensureByCode(code);
    if (!live) return null;
    return this.projectFor(live.state.id, live, userId);
  }

  async findByCode(code: string): Promise<GameTruth | null> {
    const live = await this.ensureByCode(code);
    return live?.state ?? null;
  }

  /** 已提交内存态的同步投影，供广播回调使用（不等待数据库）。 */
  viewNow(gameId: string, userId: string): GameView | null {
    const live = this.games.get(gameId);
    if (!live) return null;
    return this.projectFor(gameId, live, userId);
  }

  /**
   * 复盘导出（M5）。默认脱敏；`reveal` 只允许本局说书人显式开启，
   * 旁观者不参与导出，避免把整局事件流当公共数据拉走。
   */
  async review(
    gameId: string,
    user: SessionUser,
    reveal: boolean,
  ): Promise<{ ok: true; review: GameReview } | { ok: false; error: EngineError }> {
    const live = await this.ensure(gameId);
    if (!live) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    const viewer = this.viewerFor(live.state, user.userId);
    if (viewer.kind === 'spectator') {
      return {
        ok: false,
        error: { code: 'AUTH_FORBIDDEN', message: '只有本局参与者可以导出复盘' },
      };
    }
    if (reveal && viewer.kind !== 'st') {
      return {
        ok: false,
        error: { code: 'AUTH_FORBIDDEN', message: '只有说书人可以导出含真相的复盘' },
      };
    }
    const events = await this.options.games.loadEvents(gameId);
    return { ok: true, review: buildReview(live.state, live.script, events, { reveal }) };
  }

  /**
   * 频道历史（M6）。权限判定与写入同源：只能读 `planChannels` 里出现过的频道，
   * 因此"能看到的频道"和"能发的频道"不会分叉；越权一律 `CHANNEL_CLOSED`。
   */
  async chatHistory(
    gameId: string,
    user: SessionUser,
    channel: string,
    before: { at: number; id: string } | null,
    limit: number,
  ): Promise<
    { ok: true; messages: ChatMessage[]; hasMore: boolean } | { ok: false; error: EngineError }
  > {
    const live = await this.ensure(gameId);
    if (!live) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    const viewer = this.viewerFor(live.state, user.userId);
    const seat = viewer.kind === 'player' ? viewer.seat : 0;
    const plan = planChannels(live.state, seat, viewer.kind);
    if (!plan.text.some((item) => channelIdKey(item.channel) === channel)) {
      return { ok: false, error: { code: 'CHANNEL_CLOSED', message: '当前不可查看该频道' } };
    }
    const rows = await this.options.games.loadChats(gameId, {
      channel,
      before,
      limit,
      // 只对公共频道应用清空标记：发牌后的公聊从零开始，等待厅记录仅留在复盘里。
      after: channel === 'public' ? live.state.publicChatClearedAt : null,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      ok: true,
      hasMore,
      messages: [...page].reverse().map((row) => ({
        id: row.id,
        channel: row.channel,
        senderSeat: row.senderSeat,
        text: row.text,
        at: row.at,
        ...(row.system ? { system: true } : {}),
      })),
    };
  }

  /**
   * 对局日志（§2.18 / D37）。复用 `events` + `chats`，不建日志表；可见性与正文都由
   * `projectLog` 一处决定，`payload` 不出引擎。`key` 允许房间码，便于 `/g/:code/log` 深链。
   */
  async log(
    key: string,
    user: SessionUser,
    query: LogQuery,
  ): Promise<{ ok: true; page: LogPage } | { ok: false; error: EngineError }> {
    const live = (await this.ensure(key)) ?? (await this.ensureByCode(key));
    if (!live) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    const viewer = this.viewerFor(live.state, user.userId);
    // D42：进行中的局只给参与者；结束后对所有登录用户开放公共条目（按旁观 player 视野）。
    if (!canReadLog(live.state, viewer)) {
      return {
        ok: false,
        error: { code: 'AUTH_FORBIDDEN', message: '只有参与者可以查看进行中的对局日志' },
      };
    }
    const auxEvents = await this.options.games.loadLogAuxEvents(live.state.id);
    const ctx = logContextOf(live.state, viewer, live.script, auxEvents);
    const context = {
      roomCode: live.state.roomCode,
      scriptName: live.script.name,
      viewer:
        viewer.kind === 'st'
          ? { kind: 'storyteller' as const, seat: null }
          : viewer.kind === 'player'
            ? { kind: 'player' as const, seat: viewer.seat }
            : { kind: 'spectator' as const, seat: null },
      seats: live.state.seats.map((seat) => ({
        seat: seat.index,
        nickname: seat.nickname ?? '',
      })),
    };
    const serverNow = this.now();
    if (query.since) {
      const newCount = await this.countLogNewer(ctx, live.state.id, query, query.since);
      return {
        ok: true,
        page: { ...context, entries: [], nextCursor: null, serverNow, newCount },
      };
    }
    const page = await this.collectLog(ctx, live.state.id, query);
    assertLogSafe(page.entries, viewer);
    return { ok: true, page: { ...context, ...page, serverNow } };
  }

  /** 每源单轮最多 `limit + 1`、最多 3 轮，直到填满本页；游标取最终返回的最后一条（D43）。 */
  private async collectLog(
    ctx: LogContext,
    gameId: string,
    query: LogQuery,
  ): Promise<{ entries: LogEntry[]; nextCursor: string | null }> {
    const positions = query.cursor ? logSourcePositions(query.cursor) : null;
    if (query.cursor && !positions) return { entries: [], nextCursor: null };
    let eventPos = positions?.events ?? null;
    let chatPos = positions?.chats ?? null;
    let eventsDone = false;
    let chatsDone = false;
    const collected: LogEntry[] = [];
    const window = query.limit + 1;

    for (let round = 0; round < 3; round += 1) {
      if (collected.length > query.limit || (eventsDone && chatsDone)) break;
      const [events, chats] = await Promise.all([
        eventsDone
          ? Promise.resolve([])
          : this.options.games.loadEventPage(gameId, {
              position: eventPos,
              direction: 'older',
              limit: window,
            }),
        chatsDone
          ? Promise.resolve([])
          : this.options.games.loadChatPage(gameId, {
              position: chatPos,
              direction: 'older',
              limit: window,
            }),
      ]);
      const batch: LogEntry[] = [];
      for (const event of events) {
        const entry = projectEventRow(ctx, event);
        if (entry) batch.push(entry);
      }
      for (const chat of chats) {
        const entry = projectChatRow(ctx, chat);
        if (entry) batch.push(entry);
      }
      sortLogEntries(batch);
      for (const entry of batch) {
        if (collected.length > query.limit) break;
        if (matchesQuery(entry, query)) collected.push(entry);
      }
      const lastEvent = events[events.length - 1];
      if (lastEvent) eventPos = { at: lastEvent.at, seq: lastEvent.seq };
      if (events.length < window) eventsDone = true;
      const lastChat = chats[chats.length - 1];
      if (lastChat) chatPos = { at: lastChat.at, id: lastChat.id };
      if (chats.length < window) chatsDone = true;
    }

    const page = collected.slice(0, query.limit);
    const more = collected.length > query.limit || !(eventsDone && chatsDone);
    const nextCursor = page.length > 0 && more ? encodeLogCursor(page[page.length - 1]!) : null;
    return { entries: page, nextCursor };
  }

  /** D41-2：只数对该 viewer 可见的条目，上限 99；用于"N 条新记录"，不返回正文。 */
  private async countLogNewer(
    ctx: LogContext,
    gameId: string,
    query: LogQuery,
    since: string,
  ): Promise<number> {
    const positions = logSourcePositions(since);
    if (!positions) return 0;
    let eventPos = positions.events;
    let chatPos = positions.chats;
    let count = 0;
    const window = 100;

    for (let round = 0; round < 3 && count < 99; round += 1) {
      const [events, chats] = await Promise.all([
        this.options.games.loadEventPage(gameId, {
          position: eventPos,
          direction: 'newer',
          limit: window,
        }),
        this.options.games.loadChatPage(gameId, {
          position: chatPos,
          direction: 'newer',
          limit: window,
        }),
      ]);
      for (const event of events) {
        const entry = projectEventRow(ctx, event);
        if (entry && matchesQuery(entry, query)) count += 1;
      }
      for (const chat of chats) {
        const entry = projectChatRow(ctx, chat);
        if (entry && matchesQuery(entry, query)) count += 1;
      }
      const lastEvent = events[events.length - 1];
      if (lastEvent) eventPos = { at: lastEvent.at, seq: lastEvent.seq };
      const lastChat = chats[chats.length - 1];
      if (lastChat) chatPos = { at: lastChat.at, id: lastChat.id };
      if (events.length < window && chats.length < window) break;
    }
    return Math.min(count, 99);
  }

  /** 大厅列表（D47）：默认不含已结束，`status=all` 才含；只下发房间卡片需要的字段。 */
  async listGames(includeEnded: boolean): Promise<
    Array<{
      gameId: string;
      roomCode: string;
      scriptId: string;
      phase: Phase;
      day: number;
      status: string;
    }>
  > {
    const records = await this.options.games.list(includeEnded);
    return records.map((record) => ({
      gameId: record.id,
      roomCode: record.roomCode,
      scriptId: record.scriptId,
      phase: record.phase,
      day: record.day,
      status: record.status,
    }));
  }

  async script(scriptId: string, userId: string | null): Promise<StoredScript | null> {
    return this.options.scripts.latestVisible(scriptId, userId, this.allowShared);
  }

  async scriptsFor(userId: string | null): Promise<StoredScript[]> {
    return this.options.scripts.listVisible(userId, this.allowShared);
  }

  private runExclusive<T>(gameId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(gameId) ?? Promise.resolve();
    const run = previous.then(task, task);
    this.chains.set(
      gameId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  private success(
    live: StoredGame,
    userId: string,
    seq: number,
    events: GameEvent[],
  ): CommandOutcome {
    return {
      ok: true,
      seq,
      view: this.projectFor(live.state.id, live, userId),
      events,
    };
  }

  private storageError(): { ok: false; error: EngineError } {
    return { ok: false, error: { code: 'STORAGE_ERROR', message: '操作未保存，请重试' } };
  }

  async execute(gameId: string, user: SessionUser, raw: unknown): Promise<CommandOutcome> {
    let live: StoredGame | null;
    try {
      live = await this.ensure(gameId);
    } catch (error) {
      this.logger.error(`读取对局失败: ${gameId}`, error);
      return this.storageError();
    }
    if (!live) {
      return { ok: false, error: { code: 'GAME_NOT_FOUND', message: '对局不存在' } };
    }

    const parsed = parseCommand(raw);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_COMMAND', message: parsed.message } };
    }
    const envelope = parsed.command;

    return this.runExclusive(gameId, async () => {
      const now = this.now();
      const cached = live.seen.get(envelope.id);
      if (cached && now - cached.at < DEDUPE_TTL_MS) {
        return this.success(live, user.userId, cached.seq, []);
      }

      let persisted: { seq: number; createdAt: number } | null;
      try {
        persisted = await this.options.games.getCommand(gameId, envelope.id);
        if (persisted && now - persisted.createdAt >= DEDUPE_TTL_MS) {
          await this.options.games.deleteCommand(gameId, envelope.id);
          persisted = null;
        }
      } catch (error) {
        this.logger.error(`读取命令幂等记录失败: ${gameId}/${envelope.id}`, error);
        return this.storageError();
      }
      if (persisted) {
        live.seen.set(envelope.id, { at: persisted.createdAt, seq: persisted.seq });
        return this.success(live, user.userId, persisted.seq, []);
      }

      const result = apply(live.state, envelope, {
        now,
        userId: user.userId,
        nickname: user.nickname,
        viewer: this.viewerFor(live.state, user.userId),
        ids: this.ids,
        random: this.random,
        script: live.script,
      });
      if (!result.ok) return { ok: false, error: result.error };

      let persistedResult: { duplicate: boolean; seq: number };
      try {
        persistedResult = await this.options.games.appendCommand({
          gameId,
          commandId: envelope.id,
          state: result.state,
          status: statusOf(result.state),
          events: result.events,
        });
      } catch (error) {
        this.logger.error(`命令落库失败，未广播: ${gameId}/${envelope.id}`, error);
        return this.storageError();
      }

      if (persistedResult.duplicate) {
        live.seen.set(envelope.id, { at: now, seq: persistedResult.seq });
        return this.success(live, user.userId, persistedResult.seq, []);
      }

      live.state = result.state;
      live.seen.set(envelope.id, { at: now, seq: result.state.seq });
      for (const [id, entry] of live.seen) {
        if (now - entry.at > DEDUPE_TTL_MS) live.seen.delete(id);
      }

      this.options.onCommitted?.(gameId, result.events);
      return this.success(live, user.userId, result.state.seq, result.events);
    });
  }

  seatOf(state: GameTruth, userId: string): number | null {
    return state.seats.find((seat) => seat.userId === userId)?.index ?? null;
  }
}

export { SCRIPT_ID, SEAT_COUNT };
