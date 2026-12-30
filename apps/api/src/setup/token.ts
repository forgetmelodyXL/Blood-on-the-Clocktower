import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, open, unlink } from 'node:fs/promises';
import path from 'node:path';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32（无填充）：32 字节 → 52 字符（D49 的可抄写形态）。 */
export function base32Encode(buffer: Buffer): string {
  let value = 0;
  let bits = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

export function generateSetupToken(): string {
  return base32Encode(randomBytes(32));
}

export function isSetupTokenShaped(value: string): boolean {
  return value.length === 52 && /^[A-Z2-7]+$/.test(value);
}

/**
 * 一次性安装口令（§2.19.2 / D49）：
 * - 文件 0600，内容为明文 + 换行；
 * - 只接受 `X-Setup-Token` 头，常量时间比较；
 * - 累计 3 次校验失败 → 删除口令文件并退出进程（由 systemd 拉起后生成新口令）。
 */
export class SetupToken {
  private failures = 0;

  private constructor(
    private readonly token: string,
    private readonly filePath: string,
    private readonly onExhausted: () => void | Promise<void>,
  ) {}

  static async create(options: {
    dataDir: string;
    onExhausted: () => void | Promise<void>;
    token?: string;
  }): Promise<SetupToken> {
    await mkdir(options.dataDir, { recursive: true, mode: 0o700 });
    const token = options.token ?? generateSetupToken();
    const filePath = path.join(options.dataDir, 'setup-token');
    // 每次进入 setup 模式都重写：旧进程失败退出后，旧口令立即作废。
    const handle = await open(filePath, 'w', 0o600);
    try {
      await handle.writeFile(`${token}\n`, 'utf8');
    } finally {
      await handle.close();
    }
    await chmod(filePath, 0o600).catch(() => undefined);
    return new SetupToken(token, filePath, options.onExhausted);
  }

  /** 口令原文只用于启动横幅打印一次，HTTP 响应里永不复述。 */
  reveal(): string {
    return this.token;
  }

  get path(): string {
    return this.filePath;
  }

  async verify(candidate: string | undefined): Promise<{ ok: boolean }> {
    if (candidate && isSetupTokenShaped(candidate)) {
      const expected = Buffer.from(this.token, 'utf8');
      const actual = Buffer.from(candidate, 'utf8');
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        return { ok: true };
      }
    }
    // 累计失败（D49）：成功校验不清零，避免"错两次、对一次"绕过退出策略。
    this.failures += 1;
    if (this.failures >= 3) {
      await this.destroy();
      await this.onExhausted();
    }
    return { ok: false };
  }

  async destroy(): Promise<void> {
    await unlink(this.filePath).catch(() => undefined);
  }
}
