import { createHash } from 'node:crypto';
import type { ScriptDefinition } from '@botc/contracts';
import { ScriptDefinitionSchema } from '@botc/contracts';
import type { PgPool } from './pool';
import type { ScriptPersistence, StoredScript } from './types';

export type { StoredScript } from './types';
export type ScriptSource = StoredScript['source'];
export type ScriptVisibility = StoredScript['visibility'];

export interface SaveScriptOptions {
  source: ScriptSource;
  visibility: ScriptVisibility;
  ownerUserId: string | null;
}

interface ScriptRow {
  id: string;
  script_id: string;
  name: string;
  version: number;
  fingerprint: string;
  source: ScriptSource;
  owner_user_id: string | null;
  visibility: ScriptVisibility;
  content: unknown;
}

/** 规范化 JSON（键排序）后取 sha256 前 12 位，与 §2.9.1 的 fingerprint 口径一致。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(',')}}`;
}

export function fingerprintOf(definition: ScriptDefinition): string {
  return createHash('sha256').update(canonicalJson(definition)).digest('hex').slice(0, 12);
}

function toStored(row: ScriptRow): StoredScript {
  return {
    id: row.id,
    scriptId: row.script_id,
    name: row.name,
    version: row.version,
    fingerprint: row.fingerprint,
    source: row.source,
    ownerUserId: row.owner_user_id,
    visibility: row.visibility,
    definition: ScriptDefinitionSchema.parse(row.content),
  };
}

export class ScriptRepository implements ScriptPersistence {
  constructor(private readonly pool: PgPool) {}

  async ensureBuiltin(definition: ScriptDefinition): Promise<StoredScript> {
    const result = await this.save(definition, {
      source: 'builtin',
      visibility: 'shared',
      ownerUserId: null,
    });
    return result.script;
  }

  async findByFingerprint(fingerprint: string): Promise<StoredScript | null> {
    const result = await this.pool.query<ScriptRow>(
      'SELECT * FROM scripts WHERE fingerprint = $1',
      [fingerprint],
    );
    const row = result.rows[0];
    return row ? toStored(row) : null;
  }

  async getVersion(versionId: string): Promise<StoredScript | null> {
    const result = await this.pool.query<ScriptRow>('SELECT * FROM scripts WHERE id = $1', [
      versionId,
    ]);
    const row = result.rows[0];
    return row ? toStored(row) : null;
  }

  /** 同内容幂等返回已有版本；内容变化则写入新 version，旧版本保留（§2.9.1）。 */
  async save(
    definition: ScriptDefinition,
    options: SaveScriptOptions,
  ): Promise<{ script: StoredScript; created: boolean }> {
    const fingerprint = fingerprintOf(definition);
    const existing = await this.findByFingerprint(fingerprint);
    if (existing) return { script: existing, created: false };

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`script:${definition.id}`]);
      const versionRow = await client.query<{ next: number }>(
        'SELECT COALESCE(MAX(version), 0) + 1 AS next FROM scripts WHERE script_id = $1',
        [definition.id],
      );
      // 内置剧本以文件里的 version 为准，避免内容已升版但库内版本号从 1 重新开始。
      const version =
        options.source === 'builtin' ? definition.version : Number(versionRow.rows[0]?.next ?? 1);
      const id = `${definition.id}@${version}`;
      if (options.source === 'builtin') {
        const conflict = await client.query<{ fingerprint: string }>(
          'SELECT fingerprint FROM scripts WHERE script_id = $1 AND version = $2',
          [definition.id, version],
        );
        if (conflict.rows[0] && conflict.rows[0].fingerprint !== fingerprint) {
          throw new Error(`内置剧本 ${definition.id} 版本 ${version} 内容已变化，请提升 version`);
        }
      }
      const inserted = await client.query<ScriptRow>(
        `INSERT INTO scripts
           (id, script_id, name, version, fingerprint, source, owner_user_id, visibility, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (fingerprint) DO NOTHING
         RETURNING *`,
        [
          id,
          definition.id,
          definition.name,
          version,
          fingerprint,
          options.source,
          options.ownerUserId,
          options.visibility,
          JSON.stringify(definition),
        ],
      );
      await client.query('COMMIT');
      const row = inserted.rows[0];
      if (row) return { script: toStored(row), created: true };
      const raced = await this.findByFingerprint(fingerprint);
      if (!raced) throw new Error('剧本写入冲突且未能读取已有版本');
      return { script: raced, created: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** 内置剧本对所有人可见；导入剧本默认仅导入者可见，开关打开后共享的也可选（D20）。 */
  async latestVisible(
    scriptId: string,
    userId: string | null,
    allowShared = false,
  ): Promise<StoredScript | null> {
    const result = await this.pool.query<ScriptRow>(
      `SELECT * FROM scripts
        WHERE script_id = $1
          AND (source = 'builtin' OR owner_user_id = $2 OR ($3 AND visibility = 'shared'))
        ORDER BY version DESC
        LIMIT 1`,
      [scriptId, userId, allowShared],
    );
    const row = result.rows[0];
    return row ? toStored(row) : null;
  }

  async listVisible(userId: string | null, allowShared = false): Promise<StoredScript[]> {
    const result = await this.pool.query<ScriptRow>(
      `SELECT DISTINCT ON (script_id) *
         FROM scripts
        WHERE source = 'builtin' OR owner_user_id = $1 OR ($2 AND visibility = 'shared')
        ORDER BY script_id, version DESC`,
      [userId, allowShared],
    );
    return result.rows.map(toStored);
  }

  /** 收回只影响之后的选用：已开局的对局锁定 `script_version_id`，不随可见性变化。 */
  async setVisibility(
    scriptId: string,
    ownerUserId: string,
    visibility: ScriptVisibility,
  ): Promise<void> {
    await this.pool.query(
      'UPDATE scripts SET visibility = $3 WHERE script_id = $1 AND owner_user_id = $2',
      [scriptId, ownerUserId, visibility],
    );
  }
}
