import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface SetupDbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl?: boolean;
}

/** `instance.json`（§2.19.1）：DB 连接串只存在这里，权限 0600。 */
export interface InstanceConfig {
  version: 1;
  /** 含口令的完整连接串；只在服务端读取，不进日志与响应。 */
  databaseUrl: string;
  database: Omit<SetupDbConfig, 'password'>;
  adminUserId: string;
  createdAt: string;
}

export const DEFAULT_DATA_DIR = '/opt/botc/data';

export function dataDirOf(env: NodeJS.ProcessEnv = process.env): string {
  return env.BOTC_DATA_DIR?.trim() || DEFAULT_DATA_DIR;
}

export function instanceConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.INSTANCE_CONFIG?.trim();
  return configured || path.join(dataDirOf(env), 'instance.json');
}

export function databaseUrlOf(config: SetupDbConfig): string {
  const auth = `${encodeURIComponent(config.user)}:${encodeURIComponent(config.password)}`;
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  const ssl = config.ssl ? '?sslmode=require' : '';
  return `postgres://${auth}@${host}:${config.port}/${encodeURIComponent(config.database)}${ssl}`;
}

/** 文件不存在返回 null；存在但解析失败抛错（由调用方转 config-error）。 */
export async function readInstanceConfig(filePath: string): Promise<InstanceConfig | null> {
  try {
    const body = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(body) as Partial<InstanceConfig>;
    if (parsed.version !== 1 || typeof parsed.databaseUrl !== 'string' || !parsed.adminUserId) {
      throw new Error('instance.json 字段缺失或版本不支持');
    }
    return parsed as InstanceConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 原子落盘：先写 `instance.json.tmp`（0600）再 rename，避免"半个配置"。 */
export async function writeInstanceConfig(
  filePath: string,
  config: InstanceConfig,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.tmp`;
  await writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await chmod(temp, 0o600).catch(() => undefined);
  await rename(temp, filePath);
}
