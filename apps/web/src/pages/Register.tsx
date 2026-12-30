import { useEffect, useState } from 'react';
import * as api from '../api';
import { AuthShell } from '../components/auth/AuthShell';
import { AUTH_COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';
import { resolveNext } from '../lib/next';

interface Props {
  onNavigate: (path: string) => void;
}

interface FieldErrors {
  nickname?: string;
  email?: string;
  password?: string;
  confirm?: string;
  form?: string;
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

/**
 * A-01 注册（设计 §15.6）：昵称 + 邮箱 + 密码。
 * 注册成功后恢复码只显示一次，勾选"已保存"之前不放出进入大厅的按钮。
 */
export function Register({ onNavigate }: Props) {
  const next = new URLSearchParams(location.search).get('next');
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [nickname, setNickname] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void api.authMe().then((result) => {
      if (result.ok) setMe(result.user);
    });
  }, []);

  const submit = async () => {
    const nextErrors: FieldErrors = {};
    const name = nickname.trim();
    if (name.length < 2 || name.length > 16) nextErrors.nickname = AUTH_COPY.nicknameRule;
    if (!isEmail(email)) nextErrors.email = AUTH_COPY.emailRule;
    if (password.length < 10) nextErrors.password = AUTH_COPY.passwordRule;
    if (password !== confirm) nextErrors.confirm = AUTH_COPY.confirmRule;
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    try {
      const result = await api.register(name, email.trim(), password);
      if (!result.ok) {
        if (result.error.code === 'NICKNAME_TAKEN') {
          setErrors({ nickname: '该昵称已被使用' });
        } else if (result.error.code === 'EMAIL_TAKEN') {
          setErrors({ email: '该邮箱已注册，可直接登录' });
        } else if (result.error.code === 'WEAK_PASSWORD') {
          setErrors({ password: textOf(result.error) });
        } else {
          setErrors({ form: textOf(result.error) });
        }
        return;
      }
      setPassword('');
      setConfirm('');
      setRecoveryCode(result.recoveryCode);
      setSaved(false);
    } finally {
      setBusy(false);
    }
  };

  if (me?.kind === 'account') {
    return (
      <AuthShell title="已登录" subtitle={AUTH_COPY.registerSubtitle} testId="auth-signed-in">
        <p className="auth-state">已登录：{me.nickname}</p>
        <div className="row-gap">
          <button type="button" className="btn btn-primary" onClick={() => onNavigate('/me')}>
            打开玩家主页
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/')}>
            返回大厅
          </button>
        </div>
      </AuthShell>
    );
  }

  if (recoveryCode) {
    return (
      <AuthShell
        title="注册成功"
        subtitle="账号已创建并登录。请先保存恢复码，再进入游戏。"
        testId="auth-register-done"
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
          onClick={() => onNavigate(resolveNext(next))}
        >
          进入游戏大厅
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={AUTH_COPY.registerTitle}
      subtitle={AUTH_COPY.registerSubtitle}
      testId="auth-page-register"
      footer={
        <>
          已有账号？{' '}
          <button
            type="button"
            className="link-btn"
            data-testid="to-login"
            onClick={() => onNavigate(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`)}
          >
            登录
          </button>
          <span className="auth-footer-sep">·</span>
          <button type="button" className="link-btn" onClick={() => onNavigate('/')}>
            以游客身份进入
          </button>
        </>
      }
    >
      <label className="field">
        <span>昵称</span>
        <input
          data-testid="register-nickname"
          value={nickname}
          maxLength={16}
          autoComplete="nickname"
          aria-invalid={Boolean(errors.nickname)}
          placeholder="2–16 个字符，全局唯一"
          onChange={(event) => setNickname(event.target.value)}
        />
        {errors.nickname ? <span className="hint-danger">{errors.nickname}</span> : null}
      </label>
      <label className="field">
        <span>邮箱</span>
        <input
          data-testid="register-email"
          type="email"
          autoComplete="email"
          value={email}
          aria-invalid={Boolean(errors.email)}
          placeholder="用于登录，注册后不可修改"
          onChange={(event) => setEmail(event.target.value)}
        />
        {errors.email ? <span className="hint-danger">{errors.email}</span> : null}
      </label>
      <label className="field">
        <span>密码</span>
        <input
          data-testid="register-password"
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
        <span>确认密码</span>
        <input
          data-testid="register-confirm"
          type="password"
          autoComplete="new-password"
          value={confirm}
          aria-invalid={Boolean(errors.confirm)}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {errors.confirm ? <span className="hint-danger">{errors.confirm}</span> : null}
      </label>
      {errors.form ? (
        <p className="error-note" data-testid="register-error">
          {errors.form}
        </p>
      ) : null}
      <button
        type="button"
        className="btn btn-primary btn-block"
        data-testid="register-submit"
        disabled={busy}
        onClick={() => void submit()}
      >
        {busy ? '正在提交…' : '注册并登录'}
      </button>
      <p className="panel-hint">邮箱不会收到验证邮件，也不会用于找回密码；找回只靠恢复码。</p>
    </AuthShell>
  );
}
