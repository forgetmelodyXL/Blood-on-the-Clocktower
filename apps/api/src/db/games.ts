import {
  DEFAULT_GAME_SETTINGS,
  channelIdKey,
  type ChannelId,
  type GameEvent,
  type GameSettings,
  type GameTruth,
  type Phase,
  type Seat,
} from '@botc/contracts';
import type { PoolClient } from 'pg';
import type { PgPool } from './pool';
import type {
  ChatPage,
  ChatPosition,
  ChatRecord,
  EventPosition,
  GamePersistence,
  GameSnapshot,
  GameStatus,
  RoomListQuery,
  RoomRecord,
  RoomStatus,
  SourceWindow,
} from './types';

export type { GameSnapshot, GameStatus } from './types';

interface GameRow {
  id: string;
  room_code: string;
  script_id: string;
  script_version_id: string;
  st_user_id: string;
  seat_count: number;
  status: GameStatus;
  phase: string;
  day: number;
  seq: number;
  settings: GameSettings;
  password_hash: string | null;
  is_test: boolean;
}

interface RoomRow {
  id: string;
  room_code: string;
  status: GameStatus;
  day: number;
  settings: Partial<GameSettings> | null;
  has_password: boolean;
  script_name: string | null;
  script_source: string | null;
  st_nickname: string | null;
  st_user_id: string;
  password_hash: string | null;
  seated: number | string;
  created_at_ms: number | string;
  created_at_text: string;
}

function roomStatusOf(status: GameStatus): RoomStatus {
  return status === 'lobby' ? 'waiting' : status;
}

function toRoomRecord(row: RoomRow): RoomRecord {
  const settings: GameSettings = { ...DEFAULT_GAME_SETTINGS, ...(row.settings ?? {}) };
  return {
    id: row.id,
    roomCode: row.room_code,
    status: roomStatusOf(row.status),
    scriptName: row.script_name ?? '',
    scriptIsCustom: row.script_source === 'imported',
    stNickname: row.st_nickname ?? '',
    seated: Number(row.seated),
    maxPlayers: settings.maxPlayers,
    hasPassword: row.has_password === true,
    spectatorVision: settings.spectatorVision,
    day: row.day,
    createdAt: Number(row.created_at_ms),
    createdAtCursor: row.created_at_text,
    settings,
    stUserId: row.st_user_id,
    passwordHash: row.password_hash,
  };
}

interface ChatRow {
  id: string;
  channel: string;
  sender_seat: number | null;
  text: string;
  at: string | number;
  system: boolean;
}

interface EventRow {
  seq: number;
  type: string;
  payload: unknown;
  actor_user_id: string | null;
  visibility: string;
  at: string | number;
}

/** 大厅/详情共用的列清单：`settings` 里的 `password_hash` 永不出现在这里。 */
const ROOM_COLUMNS = `
  g.id,
  g.room_code,
  g.status,
  g.day,
  g.settings,
  (g.password_hash IS NOT NULL) AS has_password,
  s.name AS script_name,
  s.source AS script_source,
  u.nickname AS st_nickname,
  g.st_user_id,
  g.password_hash,
  COALESCE(seats.seated, 0) AS seated,
  (extract(epoch FROM g.created_at) * 1000)::bigint AS created_at_ms,
  g.created_at::text AS created_at_text
`;

function toRecord(row: GameRow): GameSnapshot {
  return {
    id: row.id,
    roomCode: row.room_code,
    scriptId: row.script_id,
    scriptVersionId: row.script_version_id,
    stUserId: row.st_user_id,
    seatCount: row.seat_count,
    status: row.status,
    phase: row.phase as Phase,
    day: row.day,
    seq: row.seq,
    settings: row.settings,
    passwordHash: row.password_hash ?? null,
    isTest: row.is_test === true,
  };
}

async function saveSeats(client: PoolClient, gameId: string, seats: Seat[]): Promise<void> {
  const values: unknown[] = [];
  const tuples = seats.map((seat) => {
    const base = values.length;
    values.push(
      gameId,
      seat.index,
      seat.userId,
      seat.nickname,
      seat.alive,
      seat.ghostVoteUsed,
      seat.trueRoleId,
      seat.shownRoleId,
      seat.alignment,
      JSON.stringify(seat.tokens),
      seat.isBot,
    );
    return `(${Array.from({ length: 11 }, (_, i) => `$${base + i + 1}`).join(', ')})`;
  });
  if (tuples.length === 0) return;
  await client.query(
    `INSERT INTO seats
       (game_id, idx, user_id, nickname, alive, ghost_vote_used, true_role_id, shown_role_id, alignment, tokens, is_bot)
     VALUES ${tuples.join(', ')}
     ON CONFLICT (game_id, idx) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       nickname = EXCLUDED.nickname,
       alive = EXCLUDED.alive,
       ghost_vote_used = EXCLUDED.ghost_vote_used,
       true_role_id = EXCLUDED.true_role_id,
       shown_role_id = EXCLUDED.shown_role_id,
       alignment = EXCLUDED.alignment,
       tokens = EXCLUDED.tokens,
       is_bot = EXCLUDED.is_bot`,
    values,
  );
}

async function insertEvents(
  client: PoolClient,
  gameId: string,
  events: GameEvent[],
): Promise<void> {
  for (const event of events) {
    await client.query(
      `INSERT INTO events (game_id, seq, type, payload, actor_user_id, visibility, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        gameId,
        event.seq,
        event.type,
        JSON.stringify(event.payload),
        event.actorUserId,
        event.visibility,
        event.at,
      ],
    );
    if (event.type === 'ChatMessageSent') {
      const raw: unknown = event.payload.channel;
      const channel =
        typeof raw === 'string' ? raw : channelIdKey(event.payload.channel as ChannelId);
      await client.query(
        `INSERT INTO chats (id, game_id, channel, sender_seat, text, at, system)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [
          event.payload.messageId,
          gameId,
          channel,
          event.payload.senderSeat,
          event.payload.text,
          event.at,
          event.payload.system === true,
        ],
      );
    }
  }
}

export class GameRepository implements GamePersistence {
  constructor(private readonly pool: PgPool) {}

  async findById(gameId: string): Promise<GameSnapshot | null> {
    const result = await this.pool.query<GameRow>('SELECT * FROM games WHERE id = $1', [gameId]);
    const row = result.rows[0];
    return row ? toRecord(row) : null;
  }

  async findByCode(roomCode: string): Promise<GameSnapshot | null> {
    const result = await this.pool.query<GameRow>('SELECT * FROM games WHERE room_code = $1', [
      roomCode.toUpperCase(),
    ]);
    const row = result.rows[0];
    return row ? toRecord(row) : null;
  }

  async list(includeEnded: boolean): Promise<GameSnapshot[]> {
    const result = await this.pool.query<GameRow>(
      includeEnded
        ? 'SELECT * FROM games ORDER BY created_at'
        : "SELECT * FROM games WHERE status IN ('lobby', 'playing') ORDER BY created_at",
    );
    return result.rows.map(toRecord);
  }

  /**
   * 大厅目录（§2.17.1）：固定 1 条聚合查询（+ 1 条 count 由调用方决定是否要）。
   * 先连剧本版本、说书人，再一次 group by 统计已入座人数，避免 N+1。
   */
  async listRooms(query: RoomListQuery): Promise<RoomRecord[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (query.status === 'waiting') where.push("g.status = 'lobby'");
    else if (query.status === 'playing') where.push("g.status = 'playing'");
    else if (query.status === 'ended') where.push("g.status = 'ended'");
    else if (query.status === 'all') where.push("g.status IN ('lobby', 'playing', 'ended')");
    else where.push("g.status IN ('lobby', 'playing')");
    if (query.password === 'without') where.push('g.password_hash IS NULL');
    if (query.cursor && query.sort === 'recent') {
      params.push(query.cursor.createdAt, query.cursor.id);
      where.push(`(g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length})`);
    }
    params.push(query.limit + 1);
    const order =
      query.sort === 'players'
        ? `(COALESCE((g.settings->>'maxPlayers')::int, 15) - COALESCE(seats.seated, 0)) ASC, g.created_at DESC, g.id DESC`
        : 'g.created_at DESC, g.id DESC';
    const result = await this.pool.query<RoomRow>(
      `SELECT ${ROOM_COLUMNS}
         FROM games g
         LEFT JOIN scripts s ON s.id = g.script_version_id
         LEFT JOIN users u ON u.id = g.st_user_id
         LEFT JOIN (
              SELECT game_id, count(*) FILTER (WHERE user_id IS NOT NULL)::int AS seated
                FROM seats GROUP BY game_id
            ) seats ON seats.game_id = g.id
        WHERE ${where.join(' AND ')}
        ORDER BY ${order}
        LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(toRoomRecord);
  }

  async findRoomById(gameId: string): Promise<RoomRecord | null> {
    return this.findRoomBy('g.id', gameId);
  }

  /** 房间码深链（`/g/:code`、`?room=CODE`）：房间码全局唯一，已结束的房间也返回。 */
  async findRoomByCode(roomCode: string): Promise<RoomRecord | null> {
    return this.findRoomBy('g.room_code', roomCode.toUpperCase());
  }

  private async findRoomBy(
    column: 'g.id' | 'g.room_code',
    value: string,
  ): Promise<RoomRecord | null> {
    const result = await this.pool.query<RoomRow>(
      `SELECT ${ROOM_COLUMNS}
         FROM games g
         LEFT JOIN scripts s ON s.id = g.script_version_id
         LEFT JOIN users u ON u.id = g.st_user_id
         LEFT JOIN (
              SELECT game_id, count(*) FILTER (WHERE user_id IS NOT NULL)::int AS seated
                FROM seats GROUP BY game_id
            ) seats ON seats.game_id = g.id
        WHERE ${column} = $1`,
      [value],
    );
    const row = result.rows[0];
    return row ? toRoomRecord(row) : null;
  }

  async setPasswordHash(gameId: string, passwordHash: string | null): Promise<void> {
    await this.pool.query('UPDATE games SET password_hash = $2 WHERE id = $1', [
      gameId,
      passwordHash,
    ]);
  }

  async loadChats(gameId: string, page: ChatPage): Promise<ChatRecord[]> {
    const params: unknown[] = [gameId, page.channel];
    let where = 'game_id = $1 AND channel = $2';
    if (page.after !== null) {
      params.push(page.after);
      where += ` AND at >= $${params.length}`;
    }
    if (page.before) {
      // 同一毫秒内用 id 兜住次序，避免翻页时重复或漏条。
      const atParam = params.length + 1;
      const idParam = params.length + 2;
      params.push(page.before.at, page.before.id);
      where += ` AND (at < $${atParam} OR (at = $${atParam} AND id < $${idParam}))`;
    }
    params.push(page.limit + 1);
    const result = await this.pool.query<ChatRow>(
      `SELECT id, channel, sender_seat, text, at, system FROM chats
       WHERE ${where}
       ORDER BY at DESC, id DESC
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map((row) => ({
      id: row.id,
      channel: row.channel,
      senderSeat: row.sender_seat === null ? null : Number(row.sender_seat),
      text: row.text,
      at: Number(row.at),
      system: row.system === true,
    }));
  }

  async loadEventPage(gameId: string, window: SourceWindow<EventPosition>): Promise<GameEvent[]> {
    const params: unknown[] = [gameId];
    let where = 'game_id = $1';
    if (window.position) {
      params.push(window.position.at, window.position.seq);
      const atParam = params.length - 1;
      const seqParam = params.length;
      const op = window.direction === 'older' ? '<' : '>';
      where += ` AND (at ${op} $${atParam} OR (at = $${atParam} AND seq ${op} $${seqParam}))`;
    }
    params.push(window.limit);
    const order = window.direction === 'older' ? 'DESC' : 'ASC';
    const result = await this.pool.query<EventRow>(
      `SELECT seq, type, payload, actor_user_id, visibility, at FROM events
       WHERE ${where}
       ORDER BY at ${order}, seq ${order}
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(
      (row) =>
        ({
          seq: Number(row.seq),
          type: row.type,
          payload: row.payload,
          actorUserId: row.actor_user_id,
          visibility: row.visibility,
          at: Number(row.at),
        }) as GameEvent,
    );
  }

  async loadChatPage(gameId: string, window: SourceWindow<ChatPosition>): Promise<ChatRecord[]> {
    const params: unknown[] = [gameId];
    let where = 'game_id = $1';
    if (window.position) {
      params.push(window.position.at, window.position.id);
      const atParam = params.length - 1;
      const idParam = params.length;
      const op = window.direction === 'older' ? '<' : '>';
      where += ` AND (at ${op} $${atParam} OR (at = $${atParam} AND id ${op} $${idParam}))`;
    }
    params.push(window.limit);
    const order = window.direction === 'older' ? 'DESC' : 'ASC';
    const result = await this.pool.query<ChatRow>(
      `SELECT id, channel, sender_seat, text, at, system FROM chats
       WHERE ${where}
       ORDER BY at ${order}, id ${order}
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map((row) => ({
      id: row.id,
      channel: row.channel,
      senderSeat: row.sender_seat === null ? null : Number(row.sender_seat),
      text: row.text,
      at: Number(row.at),
      system: row.system === true,
    }));
  }

  async loadLogAuxEvents(gameId: string): Promise<GameEvent[]> {
    const result = await this.pool.query<EventRow>(
      `SELECT seq, type, payload, actor_user_id, visibility, at FROM events
       WHERE game_id = $1 AND type IN ('PhaseChanged', 'NightInfoDelivered')
       ORDER BY seq`,
      [gameId],
    );
    return result.rows.map(
      (row) =>
        ({
          seq: Number(row.seq),
          type: row.type,
          payload: row.payload,
          actorUserId: row.actor_user_id,
          visibility: row.visibility,
          at: Number(row.at),
        }) as GameEvent,
    );
  }

  async updateScriptVersion(
    gameId: string,
    scriptId: string,
    scriptVersionId: string,
  ): Promise<void> {
    await this.pool.query('UPDATE games SET script_id = $2, script_version_id = $3 WHERE id = $1', [
      gameId,
      scriptId,
      scriptVersionId,
    ]);
  }

  async loadEvents(gameId: string): Promise<GameEvent[]> {
    const result = await this.pool.query<EventRow>(
      'SELECT seq, type, payload, actor_user_id, visibility, at FROM events WHERE game_id = $1 ORDER BY seq',
      [gameId],
    );
    return result.rows.map(
      (row) =>
        ({
          seq: Number(row.seq),
          type: row.type,
          payload: row.payload,
          actorUserId: row.actor_user_id,
          visibility: row.visibility,
          at: Number(row.at),
        }) as GameEvent,
    );
  }

  async insertGame(record: GameSnapshot, seats: Seat[], events: GameEvent[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO games
           (id, room_code, script_id, script_version_id, st_user_id, seat_count, status, phase, day, seq, settings, password_hash, is_test)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          record.id,
          record.roomCode,
          record.scriptId,
          record.scriptVersionId,
          record.stUserId,
          record.seatCount,
          record.status,
          record.phase,
          record.day,
          record.seq,
          JSON.stringify(record.settings),
          record.passwordHash,
          record.isTest,
        ],
      );
      await saveSeats(client, record.id, seats);
      await insertEvents(client, record.id, events);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 命令事务：幂等记录 + 事件 + 当前态快照同一事务提交。
   * 返回 `duplicate=true` 表示该 command id 已处理过，调用方不得再次广播。
   */
  async appendCommand(input: {
    gameId: string;
    commandId: string;
    state: GameTruth;
    status: GameStatus;
    events: GameEvent[];
  }): Promise<{ duplicate: boolean; seq: number }> {
    const { gameId, commandId, state, status, events } = input;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const command = await client.query<{ seq: number }>(
        `INSERT INTO commands (game_id, command_id, seq)
         VALUES ($1, $2, $3)
         ON CONFLICT (game_id, command_id) DO NOTHING
         RETURNING seq`,
        [gameId, commandId, state.seq],
      );
      if (command.rowCount === 0) {
        const existing = await client.query<{ seq: number }>(
          'SELECT seq FROM commands WHERE game_id = $1 AND command_id = $2',
          [gameId, commandId],
        );
        await client.query('ROLLBACK');
        return { duplicate: true, seq: Number(existing.rows[0]?.seq ?? state.seq) };
      }

      await insertEvents(client, gameId, events);
      const updated = await client.query(
        `UPDATE games
            SET phase = $2,
                day = $3,
                seq = $4,
                status = $5,
                settings = $6,
                ended_at = CASE WHEN $5 = 'ended' THEN COALESCE(ended_at, now()) ELSE ended_at END
          WHERE id = $1`,
        [gameId, state.phase, state.day, state.seq, status, JSON.stringify(state.settings)],
      );
      if (updated.rowCount !== 1) throw new Error(`对局不存在: ${gameId}`);
      await saveSeats(client, gameId, state.seats);
      await client.query('COMMIT');
      return { duplicate: false, seq: state.seq };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getCommand(
    gameId: string,
    commandId: string,
  ): Promise<{ seq: number; createdAt: number } | null> {
    const result = await this.pool.query<{ seq: number; at: string }>(
      `SELECT seq, (extract(epoch FROM created_at) * 1000)::bigint AS at
         FROM commands WHERE game_id = $1 AND command_id = $2`,
      [gameId, commandId],
    );
    const row = result.rows[0];
    return row ? { seq: Number(row.seq), createdAt: Number(row.at) } : null;
  }

  async deleteCommand(gameId: string, commandId: string): Promise<void> {
    await this.pool.query('DELETE FROM commands WHERE game_id = $1 AND command_id = $2', [
      gameId,
      commandId,
    ]);
  }
}
