/** Origin 白名单（§2.15.5 / §2.15.6）：HTTP 与 Socket 共用同一判定。 */
export function parseOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 没配置白名单时视为"本地单机开发"，不拦（同源 SPA + SameSite=Lax 仍是默认防线）；
 * 一旦配置，缺失 Origin 与跨站 Origin 一律拒绝。
 */
export function isOriginAllowed(origin: string | undefined, origins: string[]): boolean {
  if (origins.length === 0) return true;
  return Boolean(origin) && origins.includes(origin as string);
}
