import { useCallback, useEffect, useState } from 'react';
import * as api from '../api';
import { AuthShell } from '../components/auth/AuthShell';
import { AUTH_COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';
import { resolveNext } from '../lib/next';

interface Props {
  onNavigate: (path: string) => void;
}

type Mode = 'login' | 'recover';

interface FieldErrors {
  identifier?: string;
  password?: string;
  code?: string;
  confirm?: string;
  form?: string;
}

/**
 * A-01 登录 / 恢复访问（设计 §15.6）。
 * 登录标识符支持用户名或已绑定邮箱；失败只回统一文案。
 * `?next=` 经 safeNextTarget 校验后才回跳，禁止开放重定向。
 */
export function Login({ onNavigate }: Props) {
  const params = new URLSearchParams(location.search);
  const next = params.get('next');
  const [mode, setMode] = useState<Mode>(params.get('mode') === 'recover' ? 'recover' : 'login');
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void api.authMe().then((result) => {
      if (result.ok) setMe(result.user);
    });
  }, []);

  const switchMode = (target: Mode) => {
    const url = new URL(location.href);
    if (target === 'recover') url.searchParams.set('mode', 'recover');
    else url.searchParams.delete('mode');
    history.replaceState(null, '', url);
    setMode(target);
    setErrors({});
    setRecoveryCode(null);
    setSaved(false);
  };

  const go = useCallback(
    (path: string) => {
      onNavigate(path);
    },
    [onNavigate],
  );

  const submitLogin = async () => {
    const nextErrors: FieldErrors = {};
    if (!identifier.trim()) nextErrors.identifier = AUTH_COPY.required;
    if (!password) nextErrors.password = AUTH_COPY.required;
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    try {
      const result = await api.login(identifier.trim(), password);
      if (!result.ok) {
        setErrors({ form: textOf(result.error) });
        return;
      }
      setPassword('');
      go(resolveNext(next));
    } finally {
      setBusy(false);
    }
  };

  const submitRecover = async () => {
    const nextErrors: FieldErrors = {};
    if (!identifier.trim()) nextErrors.identifier = AUTH_COPY.required;
    if (!code.trim()) nextErrors.code = AUTH_COPY.required;
    if (password.length < 10) nextErrors.password = AUTH_COPY.passwordRule;
    if (password !== confirm) nextErrors.confirm = AUTH_COPY.confirmRule;
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    try {
      const result = await api.recover(identifier.trim(), code.trim(), password);
      if (!result.ok) {
        setErrors({
          form:
            result.error.code === 'RECOVERY_CODE_INVALID'
              ? '账号或恢复码不正确'
              : textOf(result.error),
        });
        return;
      }
      setRecoveryCode(result.recoveryCode);
      setPassword('');
      setConfirm('');
      setCode('');
      setSaved(false);
    } finally {
      setBusy(false);
    }
  };

  if (recoveryCode) {
    return (
      <AuthShell
        title="恢复成功"
        subtitle="旧恢复码已失效，并生成了新的恢复码。"
        testId="auth-recovery-done"
      >
        <p className="auth-code code-block" data-testid="recovery-code">
          {recoveryCode}
        </p>
        <p className="panel-hint">{AUTH_COPY.recoveryOnce}</p>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void navigator.clipboard?.writeText(recoveryCode).catch(() => undefined)}
        >
          复制恢复码
        </button>
        <label className="inline">
          <input
            type="checkbox"
            data-testid="recovery-saved"
            checked={saved}
            onChange={(event) => setSaved(event.target.checked)}
          />
          {AUTH_COPY.recoverySaved}
        </label>
        <button
          type="button"
          className="btn btn-primary btn-block"
          data-testid="recovery-continue"
          disabled={!saved}
          onClick={() => {
            switchMode('login');
            go(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`);
          }}
        >
          返回登录
        </button>
      </AuthShell>
    );
  }

  if (me && mode === 'login') {
    return (
      <AuthShell title="已登录" subtitle={AUTH_COPY.loginSubtitle} testId="auth-signed-in">
        <p className="auth-state" data-testid="auth-signed-in-name">
          已登录：{me.nickname}
        </p>
        <div className="row-gap">
          <button type="button" className="btn btn-primary" onClick={() => go('/me')}>
            打开玩家主页
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => go(resolveNext(next))}>
            继续前往
          </button>
        </div>
      </AuthShell>
    );
  }

  if (mode === 'recover') {
    return (
      <AuthShell
        title={AUTH_COPY.recoverTitle}
        subtitle={AUTH_COPY.recoverSubtitle}
        testId="auth-page-recover"
        footer={
          <button type="button" className="link-btn" onClick={() => switchMode('login')}>
            返回登录
          </button>
        }
      >
        <label className="field">
          <span>用户名或邮箱</span>
          <input
            data-testid="recover-identifier"
            autoComplete="username"
            value={identifier}
            aria-invalid={Boolean(errors.identifier)}
            onChange={(event) => setIdentifier(event.target.value)}
          />
          {errors.identifier ? <span className="hint-danger">{errors.identifier}</span> : null}
        </label>
        <label className="field">
          <span>恢复码</span>
          <input
            data-testid="recover-code"
            className="code-mono"
            value={code}
            placeholder="XXXX-XXXX-XXXX"
            aria-invalid={Boolean(errors.code)}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
          />
          {errors.code ? <span className="hint-danger">{errors.code}</span> : null}
        </label>
        <label className="field">
          <span>新密码</span>
          <input
            data-testid="recover-password"
            type="password"
            autoComplete="new-password"
            value={password}
            aria-invalid={Boolean(errors.password)}
            onChange={(event) => setPassword(event.target.value)}
          />
          {errors.password ? (
            <span className="hint-danger">{errors.password}</span>
          ) : (
            <span className="hint">{AUTH_COPY.passwordHint}</span>
          )}
        </label>
        <label className="field">
          <span>确认新密码</span>
          <input
            data-testid="recover-confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            aria-invalid={Boolean(errors.confirm)}
            onChange={(event) => setConfirm(event.target.value)}
          />
          {errors.confirm ? <span className="hint-danger">{errors.confirm}</span> : null}
        </label>
        {errors.form ? (
          <p className="error-note" data-testid="recover-error">
            {errors.form}
          </p>
        ) : null}
        <button
          type="button"
          className="btn btn-primary btn-block"
          data-testid="recover-submit"
          disabled={busy}
          onClick={() => void submitRecover()}
        >
          {busy ? '正在提交…' : '重置密码'}
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={AUTH_COPY.loginTitle}
      subtitle={AUTH_COPY.loginSubtitle}
      testId="auth-page-login"
      footer={
        <>
          没有账号？{' '}
          <button
            type="button"
            className="link-btn"
            data-testid="to-register"
            onClick={() => go(`/register${next ? `?next=${encodeURIComponent(next)}` : ''}`)}
          >
            注册
          </button>
          <span className="auth-footer-sep">·</span>
          <button type="button" className="link-btn" onClick={() => go('/')}>
            返回游戏大厅
          </button>
        </>
      }
    >
      <label className="field">
        <span>用户名或邮箱</span>
        <input
          data-testid="login-identifier"
          autoComplete="username"
          value={identifier}
          aria-invalid={Boolean(errors.identifier)}
          onChange={(event) => setIdentifier(event.target.value)}
        />
        {errors.identifier ? (
          <span className="hint-danger">{errors.identifier}</span>
        ) : (
          <span className="hint">{AUTH_COPY.loginIdentifierHint}</span>
        )}
      </label>
      <label className="field">
        <span>密码</span>
        <input
          data-testid="login-password"
          type="password"
          autoComplete="current-password"
          value={password}
          aria-invalid={Boolean(errors.password)}
          onChange={(event) => setPassword(event.target.value)}
        />
        {errors.password ? <span className="hint-danger">{errors.password}</span> : null}
      </label>
      {errors.form ? (
        <p className="error-note" data-testid="login-error">
          {errors.form}
        </p>
      ) : null}
      <button
        type="button"
        className="btn btn-primary btn-block"
        data-testid="login-submit"
        disabled={busy}
        onClick={() => void submitLogin()}
      >
        {busy ? '正在登录…' : '登录'}
      </button>
      <button
        type="button"
        className="link-btn auth-help"
        data-testid="auth-recover-link"
        onClick={() => switchMode('recover')}
      >
        忘记密码？用恢复码恢复访问
      </button>
    </AuthShell>
  );
}
