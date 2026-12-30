/**
 * `?next=` 回跳白名单（§2.15.2）：只允许同源、以 `/` 开头的站内路径。
 * 不用"字符串是否包含 ://"这种判断——`/\evil.com`、`//evil.com` 与
 * 编码变体都会被 URL 解析器折叠，必须用解析后的 origin 比较。
 */
export function safeNextTarget(raw: string | null, origin = location.origin): string {
  if (!raw) return '/';
  try {
    const url = new URL(raw, origin);
    if (url.origin !== origin) return '/';
    if (!url.pathname.startsWith('/') || url.pathname.startsWith('//')) return '/';
    const target = `${url.pathname}${url.search}${url.hash}`;
    if (target.startsWith('//') || target.startsWith('/\\')) return '/';
    return target;
  } catch {
    return '/';
  }
}

/** 回跳目标与站内深链一一对应：`/g/:code` 本身就是合法的房间详情深链。 */
export function resolveNext(raw: string | null): string {
  return safeNextTarget(raw);
}
