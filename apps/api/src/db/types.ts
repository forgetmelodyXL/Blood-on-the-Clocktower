import type {
  GameEvent,
  GameSettings,
  GameTruth,
  Phase,
  ScriptDefinition,
  Seat,
} from '@botc/contracts';

export type GameStatus = 'lobby' | 'playing' | 'ended';

/** `games` 行的内存投影；事件之外的创建期常量从这一份快照读取。 */
export interface GameSnapshot {
  id: string;
  roomCode: string;
  scriptId: string;
  scriptVersionId: string;
  stUserId: string;
  seatCount: number;
  status: GameStatus;
  phase: Phase;
  day: number;
  seq: number;
  settings: GameSettings;
  /** 房间口令哈希（§2.17.4）：只落库与校验用，永远不进入任何 DTO。 */
  passwordHash: string | null;
  /** 测试局（§2.16.4）：不影响回放规则，只影响入口可见性与数据保留。 */
  isTest: boolean;
}

export type RoomStatus = 'waiting' | 'playing' | 'ended';

/** 大厅卡片：一条聚合查询的结果，不含座位名单与任何身份信息（§2.17.1）。 */
export interface RoomRecord {
  id: string;
  roomCode: string;
  status: RoomStatus;
  scriptName: string;
  scriptIsCustom: boolean;
  stNickname: string;
  seated: number;
  maxPlayers: number;
  hasPassword: boolean;
  /** 公开设置：卡片第四行据此区分"玩家视野/说书人视野"旁观（设计 §15.2）。 */
  spectatorVision: 'player' | 'storyteller';
  day: number;
  createdAt: number;
  /** 内部字段：`created_at` 的完整精度文本，用于 keyset 游标（毫秒会丢微秒导致重复）。 */
  createdAtCursor: string;
  /** 房间设置（已按默认值补齐）；`passwordHash` 不在其中。 */
  settings: GameSettings;
  /** 内部字段：只用于鉴权与口令校验，**任何响应都不得包含**。 */
  stUserId: string;
  passwordHash: string | null;
}

export interface RoomListQuery {
  status: RoomStatus | 'all' | 'active';
  password: 'any' | 'without';
  sort: 'recent' | 'players';
  cursor: { createdAt: string; id: string } | null;
  limit: number;
}

export interface StoredScript {
  id: string;
  scriptId: string;
  name: string;
  version: number;
  fingerprint: string;
  source: 'builtin' | 'imported';
  ownerUserId: string | null;
  visibility: 'private' | 'shared';
  definition: ScriptDefinition;
}

/** `chats` 行（§2.8）：历史分页只读这一张表，不回放事件。 */
export interface ChatRecord {
  id: string;
  channel: string;
  senderSeat: number | null;
  text: string;
  at: number;
  system: boolean;
}

export interface ChatPage {
  channel: string;
  before: { at: number; id: string } | null;
  limit: number;
  /** 公共频道清空标记：只返回不早于它的消息（行保留，复盘导出仍可看到等待厅记录）。 */
  after: number | null;
}

/** 日志页按源翻页的窗口（D43）：`older` 用 `<`、`newer` 用 `>`，`null` 边界表示不限。 */
export interface SourceWindow<T> {
  position: T | null;
  direction: 'older' | 'newer';
  limit: number;
}

export type EventPosition = { at: number; seq: number };
export type ChatPosition = { at: number; id: string };

export interface GamePersistence {
  insertGame(record: GameSnapshot, seats: Seat[], events: GameEvent[]): Promise<void>;
  /** 大厅列表：默认只列进行中；`includeEnded` 对应 `status=all`（D47）。 */
  list(includeEnded: boolean): Promise<GameSnapshot[]>;
  /** 大厅目录（§2.17.1）：一条聚合查询，禁止逐行补人数/剧本。 */
  listRooms(query: RoomListQuery): Promise<RoomRecord[]>;
  findRoomById(gameId: string): Promise<RoomRecord | null>;
  findRoomByCode(roomCode: string): Promise<RoomRecord | null>;
  findById(gameId: string): Promise<GameSnapshot | null>;
  findByCode(roomCode: string): Promise<GameSnapshot | null>;
  /** 房间口令只在 `lobby` 由说书人写入/清除（§2.17.4）。 */
  setPasswordHash(gameId: string, passwordHash: string | null): Promise<void>;
  /** 换剧本只发生在大厅，版本号随行更新，保证重放/复盘用同一份规则。 */
  updateScriptVersion(gameId: string, scriptId: string, scriptVersionId: string): Promise<void>;
  loadEvents(gameId: string): Promise<GameEvent[]>;
  /** 某频道的历史，按时间倒序取 `limit + 1` 条用于判断 `hasMore`。 */
  loadChats(gameId: string, page: ChatPage): Promise<ChatRecord[]>;
  /** 日志页的事件窗口：走 `events(game_id, seq)`，每次最多 `limit` 行（D43 有界补取）。 */
  loadEventPage(gameId: string, window: SourceWindow<EventPosition>): Promise<GameEvent[]>;
  /** 日志页的聊天窗口：走 `chats(game_id, channel, at)` 之外的全频道 `(at, id)` 索引。 */
  loadChatPage(gameId: string, window: SourceWindow<ChatPosition>): Promise<ChatRecord[]>;
  /** 天/阶段只由 `PhaseChanged` 推导（D41-1）；`NightInfoDelivered` 用于唤醒条目去重（D46）。 */
  loadLogAuxEvents(gameId: string): Promise<GameEvent[]>;
  appendCommand(input: {
    gameId: string;
    commandId: string;
    state: GameTruth;
    status: GameStatus;
    events: GameEvent[];
  }): Promise<{ duplicate: boolean; seq: number }>;
  getCommand(gameId: string, commandId: string): Promise<{ seq: number; createdAt: number } | null>;
  deleteCommand(gameId: string, commandId: string): Promise<void>;
}

export interface ScriptPersistence {
  ensureBuiltin(definition: ScriptDefinition): Promise<StoredScript>;
  getVersion(versionId: string): Promise<StoredScript | null>;
  latestVisible(
    scriptId: string,
    userId: string | null,
    allowShared?: boolean,
  ): Promise<StoredScript | null>;
  listVisible(userId: string | null, allowShared?: boolean): Promise<StoredScript[]>;
  /** 共享/收回（D20）：只影响之后的选用，不回溯修改已锁定版本的对局。 */
  setVisibility(
    scriptId: string,
    ownerUserId: string,
    visibility: StoredScript['visibility'],
  ): Promise<void>;
}
