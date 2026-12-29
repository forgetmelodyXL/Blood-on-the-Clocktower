import { useState } from 'react';
import type { AuthUser } from '../../api';
import { COPY } from '../../lib/copy';
import { Badge } from '../ui/Badge';

type AuthMode = 'login' | 'register' | 'recover';

interface Props {
  me: AuthUser | null;
  recoveryCode: string | null;
  onAuth: (
    mode: AuthMode,
    username: string,
    password: string,
    code: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  onUpgrade: (username: string, password: string) => Promise<{ ok: boolean; message?: string }>;
  onLogout: () => void;
}

/** 登录/注册/恢复码最小规格（清单 §5.5）：错误文案不泄露账号存在性。 */
export function AuthCard({ me, recoveryCode, onAuth, onUpgrade, onLogout }: Props) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (task: () => Promise<{ ok: boolean; message?: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      if (!result.ok) setError(result.message ?? '操作失败');
      else setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel auth-card" data-testid="auth-card">
      <header className="panel-head">
        <h3>账号</h3>
        {me?.kind === 'account' ? <Badge tone="success">已登录</Badge> : null}
      </header>
      <p className="auth-state" data-testid="auth-state">
        {me?.kind === 'account'
          ? `已登录：${me.username}（${me.nickname}）`
          : me?.kind === 'guest'
            ? COPY.guestHint
            : COPY.anonymousHint}
      </p>

      {me?.kind === 'account' ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="logout"
          onClick={onLogout}
        >
          登出
        </button>
      ) : (
        <>
          <div className="segmented">
            {(['login', 'register', 'recover'] as const).map((item) => (
              <button
                key={item}
                type="button"
                data-testid={`auth-tab-${item}`}
                className={mode === item ? 'is-active' : ''}
                aria-pressed={mode === item}
                onClick={() => setMode(item)}
              >
                {item === 'login' ? '登录' : item === 'register' ? '注册' : '恢复码重置'}
              </button>
            ))}
          </div>
          <label className="field">
            <span>登录名</span>
            <input
              data-testid="auth-username"
              value={name}
              maxLength={20}
              autoComplete="username"
              onChange={(event) => setName(event.target.value)}
              placeholder="3–20 位字母数字下划线"
            />
          </label>
          <label className="field">
            <span>密码</span>
            <input
              data-testid="auth-password"
              type="password"
              value={password}
              maxLength={72}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="至少 10 位"
            />
          </label>
          {mode === 'recover' ? (
            <label className="field">
              <span>恢复码</span>
              <input
                data-testid="auth-code"
                value={code}
                maxLength={20}
                onChange={(event) => setCode(event.target.value)}
                placeholder="XXXX-XXXX-XXXX"
              />
            </label>
          ) : null}
          <button
            type="button"
            className="btn btn-primary"
            data-testid="auth-submit"
            disabled={busy || !name.trim() || !password}
            onClick={() => void submit(() => onAuth(mode, name.trim(), password, code.trim()))}
          >
            {mode === 'login' ? '登录' : mode === 'register' ? '注册并登录' : '重置密码'}
          </button>
          {me?.kind === 'guest' ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="auth-upgrade"
              disabled={busy || !name.trim() || !password}
              onClick={() => void submit(() => onUpgrade(name.trim(), password))}
            >
              把当前游客升级为账号
            </button>
          ) : null}
        </>
      )}

      {error ? (
        <p className="inline-error" data-testid="auth-error">
          {error}
        </p>
      ) : null}
      {recoveryCode ? (
        <p className="inline-warning" data-testid="recovery-code">
          恢复码只显示一次，请自行保存：{recoveryCode}
        </p>
      ) : null}
    </section>
  );
}
