import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * 最小 `.env.development` 读取器（§3.8）：不引第三方依赖，不覆盖已存在的环境变量。
 * 只在本地开发用；生产由 compose 注入环境变量。
 */
export async function loadEnvFile(
  file = path.join(process.cwd(), '.env.development'),
): Promise<void> {
  let body: string;
  try {
    body = await readFile(file, 'utf8');
  } catch {
    return;
  }
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index);
    if (process.env[key] !== undefined) continue;
    process.env[key] = line.slice(index + 1);
  }
}
