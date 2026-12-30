/** 邮箱规范化与展示（§2.15.2）：库内只存 trim + 小写，唯一索引也建在小写列上。 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * 掩码只用于回显：`Foo@Bar.com` → `f***@bar.com`。
 * 认证接口不回传完整邮箱（§2.15.11），改邮箱也没有写入口。
 */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at);
  return `${local.slice(0, 1)}***${domain}`;
}
