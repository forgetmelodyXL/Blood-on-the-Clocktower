import { randomBytes } from 'node:crypto';
import { createPool } from '../db/pool';
import { UserRepository } from '../db/users';
import { SessionRepository } from '../db/sessions';
import { AuthEventRepository } from '../db/authEvents';
import { hashPassword, validatePassword } from '../auth/password';
import { generateRecoveryCode, hashRecoveryCode } from '../auth/recovery';
import { normalizeEmail } from '../auth/email';

/**
 * 部署者兜底重置（§2.15.2）：不依赖邮件，可审计。
 *   node dist/cli/reset-password.js <用户名或邮箱> [--password=...]
 * 不给 `--password` 时生成一次性随机密码，只在标准输出出现一次。
 * 重置会作废该账号全部会话，并重新生成恢复码。
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const identifier = args.find((arg) => !arg.startsWith('--'));
  const given = args.find((arg) => arg.startsWith('--password='))?.slice('--password='.length);
  if (!identifier) {
    process.stderr.write('用法：reset-password <用户名或邮箱> [--password=<新密码>]\n');
    process.exit(1);
  }
  const password = given ?? randomBytes(12).toString('base64url');
  const normalized = normalizeEmail(identifier);

  const pool = createPool();
  try {
    const users = new UserRepository(pool);
    const credential =
      (await users.findCredentialByEmail(normalized)) ??
      (normalized.includes('@') ? null : await users.findCredentialByUsername(normalized));
    if (!credential || credential.kind !== 'account') {
      process.stderr.write(`账号不存在：${identifier}\n`);
      process.exit(1);
    }
    const policy = validatePassword(password, {
      username: credential.username,
      email: credential.email,
    });
    if (policy) {
      process.stderr.write(`密码不合规：${policy.message}\n`);
      process.exit(1);
    }
    const recoveryCode = generateRecoveryCode();
    await users.setPassword(
      credential.userId,
      await hashPassword(password),
      await hashRecoveryCode(recoveryCode),
    );
    const revoked = await new SessionRepository(pool).deleteAllForUser(credential.userId);
    await new AuthEventRepository(pool).record('cli_reset', credential.userId, null);
    process.stdout.write(
      `已重置 ${identifier}（作废会话 ${revoked} 个）\n新密码：${password}\n新恢复码：${recoveryCode}\n`,
    );
  } finally {
    await pool.end();
  }
}

await main();
