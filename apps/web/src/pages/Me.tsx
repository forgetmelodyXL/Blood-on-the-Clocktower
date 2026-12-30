import { useCallback, useEffect, useState } from 'react';
import * as api from '../api';
import { Badge } from '../components/ui/Badge';
import { AUTH_COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';

interface Props {
  onNavigate: (path: string) => void;
}

interface FieldErrors {
  nickname?: string;
  email?: string;
  password?: string;
  current?: string;
  confirm?: string;
  form?: string;
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function dateOf(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

/**
 * P-01 玩家主页（设计 §15.7）：资料、改昵称、改密码、邮箱只读、会话与设备。
 * 邮箱没有写入口：页面上的只读输入框只是回显，服务端也不接受 email 字段。
 */
export function Me({ onNavigate }: Props) {
  const [profile, setProfile] = useState<api.MeProfile | null>(null);
  const [sessions, setSessions] = useState<api.SessionInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [nickname, setNickname] = useState('');
  const [nickErrors, setNickErrors] = useState<FieldErrors>({});
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordErrors, setPasswordErrors] = useState<FieldErrors>({});
  const [bindEmailValue, setBindEmailValue] = useState('');
  const [bindError, setBindError] = useState<string | null>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    const result = await api.getProfile();
    if (!result.ok) {
      if (result.error.code === 'AUTH_REQUIRED') {
        onNavigate('/login?next=/me');
        return;
      }
      setLoadError(textOf(result.error));
      return;
    }
    setLoadError(null);
    setProfile(result.profile);
    setNickname(result.profile.nickname);
    const list = await api.getSessions();
    if (list.ok) setSessions(list.sessions);
  }, [onNavigate]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const saveNickname = async () => {
    const name = nickname.trim();
    if (name.length < 2 || name.length > 16) {
      setNickErrors({ nickname: AUTH_COPY.nicknameRule });
      return;
    }
    setBusy(true);
    setNickErrors({});
    try {
      const result = await api.updateProfile(name);
      if (!result.ok) {
        setNickErrors(
          result.error.code === 'NICKNAME_TAKEN'
            ? { nickname: '该昵称已被使用' }
            : { form: textOf(result.error) },
        );
        return;
      }
      setProfile(result.profile);
      setNotice(AUTH_COPY.profileSaved);
    } finally {
      setBusy(false);
    }
  };

  const savePassword = async () => {
    const errors: FieldErrors = {};
    if (!currentPassword) errors.current = AUTH_COPY.required;
    if (newPassword.length < 10) errors.password = AUTH_COPY.passwordRule;
    if (newPassword !== confirmPassword) errors.confirm = AUTH_COPY.confirmRule;
    setPasswordErrors(errors);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    try {
      const result = await api.changePassword(currentPassword, newPassword);
      if (!result.ok) {
        setPasswordErrors(
          result.error.code === 'INVALID_CREDENTIALS'
            ? { current: '当前密码不正确' }
            : { form: textOf(result.error) },
        );
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice(AUTH_COPY.passwordSaved(result.revoked));
      const list = await api.getSessions();
      if (list.ok) setSessions(list.sessions);
    } finally {
      setBusy(false);
    }
  };

  const bindEmail = async () => {
    if (!isEmail(bindEmailValue)) {
      setBindError(AUTH_COPY.emailRule);
      return;
    }
    setBusy(true);
    setBindError(null);
    try {
      const result = await api.bindEmail(bindEmailValue.trim());
      if (!result.ok) {
        setBindError(result.error.code === 'EMAIL_TAKEN' ? '该邮箱已注册' : textOf(result.error));
        return;
      }
      setBindEmailValue('');
      setNotice(AUTH_COPY.emailBound);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const logoutOthers = async () => {
    setBusy(true);
    setConfirmOthers(false);
    try {
      const result = await api.logoutOthers();
      if (!result.ok) {
        setLoadError(textOf(result.error));
        return;
      }
      setNotice(`已退出 ${result.revoked} 个其他设备。`);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const removeSession = async (id: string) => {
    setBusy(true);
    try {
      const result = await api.logoutSession(id);
      if (!result.ok) {
        setLoadError(textOf(result.error));
        return;
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true);
    try {
      await api.logout();
      onNavigate('/');
    } finally {
      setBusy(false);
    }
  };

  if (!profile) {
    return (
      <main className="account-page" data-testid="account-page">
        {loadError ? (
          <p className="error-note">{loadError}</p>
        ) : (
          <p className="panel-hint">正在加载账号资料…</p>
        )}
      </main>
    );
  }

  const others = sessions.filter((session) => !session.current);

  return (
    <main className="account-page" data-testid="account-page">
      <header className="account-head">
        <div>
          <p className="entry-eyebrow">PLAYER ACCOUNT</p>
          <h1>玩家主页</h1>
        </div>
        <div className="row-gap">
          <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/')}>
            返回游戏大厅
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="account-logout"
            disabled={busy}
            onClick={() => void logout()}
          >
            退出登录
          </button>
        </div>
      </header>

      {notice ? (
        <p className="inline-note" data-testid="account-notice">
          {notice}
        </p>
      ) : null}
      {loadError ? <p className="error-note">{loadError}</p> : null}

      <div className="account-grid">
        <aside className="panel account-card">
          <div className="account-avatar" aria-hidden="true">
            {profile.nickname.slice(0, 1)}
          </div>
          <h2 data-testid="account-nickname">{profile.nickname}</h2>
          <div className="account-badges">
            {profile.kind === 'account' ? (
              <Badge tone="success">账号</Badge>
            ) : (
              <Badge tone="warning">游客</Badge>
            )}
            {profile.role === 'admin' ? <Badge tone="accent">管理员</Badge> : null}
            {profile.needsEmail ? <Badge tone="warning">待补邮箱</Badge> : null}
          </div>
          <dl className="kv-grid account-facts">
            <dt>注册时间</dt>
            <dd>{dateOf(profile.createdAt)}</dd>
            <dt>参与对局</dt>
            <dd>{profile.gameCount}</dd>
            <dt>登录设备</dt>
            <dd>{sessions.length}</dd>
            <dt>邮箱</dt>
            <dd data-testid="account-email-summary">{profile.email ?? '未绑定'}</dd>
          </dl>
        </aside>

        <div className="account-main">
          {recoveryCode ? (
            <section className="panel" data-testid="account-recovery">
              <header className="panel-head">
                <h3>新的恢复码</h3>
              </header>
              <p className="auth-code code-block" data-testid="recovery-code">
                {recoveryCode}
              </p>
              <p className="panel-hint">{AUTH_COPY.recoveryOnce}</p>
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
                className="btn btn-primary"
                data-testid="recovery-continue"
                disabled={!saved}
                onClick={() => setRecoveryCode(null)}
              >
                我已保存
              </button>
            </section>
          ) : null}

          {profile.needsEmail ? (
            <section className="panel" data-testid="bind-email-card">
              <header className="panel-head">
                <h3>补充邮箱</h3>
                <Badge tone="warning">旧账号迁移</Badge>
              </header>
              <p className="panel-hint">
                你使用的是旧版用户名账号。绑定邮箱后即可用邮箱登录，且邮箱不可修改。
              </p>
              <label className="field">
                <span>邮箱</span>
                <input
                  data-testid="bind-email-input"
                  type="email"
                  autoComplete="email"
                  value={bindEmailValue}
                  onChange={(event) => setBindEmailValue(event.target.value)}
                />
                {bindError ? <span className="hint-danger">{bindError}</span> : null}
              </label>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="bind-email-save"
                disabled={busy}
                onClick={() => void bindEmail()}
              >
                绑定邮箱
              </button>
            </section>
          ) : null}

          {profile.kind === 'guest' ? (
            <UpgradeCard
              nickname={profile.nickname}
              busy={busy}
              onUpgraded={async (issued) => {
                setRecoveryCode(issued);
                setSaved(false);
                await load();
              }}
            />
          ) : null}

          <section className="panel" data-testid="profile-card">
            <header className="panel-head">
              <h3>个人资料</h3>
            </header>
            <label className="field">
              <span>昵称</span>
              <input
                data-testid="nickname-input"
                value={nickname}
                maxLength={16}
                onChange={(event) => setNickname(event.target.value)}
              />
              {nickErrors.nickname ? (
                <span className="hint-danger" data-testid="nickname-error">
                  {nickErrors.nickname}
                </span>
              ) : (
                <span className="hint">2–16 个字符，全局唯一；改名后旧昵称会被释放。</span>
              )}
            </label>
            <label className="field">
              <span>
                邮箱 <Badge tone="neutral">只读</Badge>
              </span>
              <input
                data-testid="email-readonly"
                value={profile.email ?? '未绑定'}
                readOnly
                aria-readonly="true"
              />
              <span className="hint" data-testid="email-note">
                {AUTH_COPY.emailReadonly}
              </span>
            </label>
            {nickErrors.form ? <p className="error-note">{nickErrors.form}</p> : null}
            <button
              type="button"
              className="btn btn-primary"
              data-testid="nickname-save"
              disabled={busy || nickname.trim() === profile.nickname}
              onClick={() => void saveNickname()}
            >
              保存昵称
            </button>
          </section>

          {profile.kind === 'account' ? (
            <section className="panel" data-testid="password-card">
              <header className="panel-head">
                <h3>修改密码</h3>
              </header>
              <label className="field">
                <span>当前密码</span>
                <input
                  data-testid="current-password"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
                {passwordErrors.current ? (
                  <span className="hint-danger" data-testid="password-error">
                    {passwordErrors.current}
                  </span>
                ) : null}
              </label>
              <label className="field">
                <span>新密码</span>
                <input
                  data-testid="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
                {passwordErrors.password ? (
                  <span className="hint-danger">{passwordErrors.password}</span>
                ) : (
                  <span className="hint">{AUTH_COPY.passwordHint}</span>
                )}
              </label>
              <label className="field">
                <span>确认新密码</span>
                <input
                  data-testid="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
                {passwordErrors.confirm ? (
                  <span className="hint-danger">{passwordErrors.confirm}</span>
                ) : null}
              </label>
              {passwordErrors.form ? <p className="error-note">{passwordErrors.form}</p> : null}
              <button
                type="button"
                className="btn btn-primary"
                data-testid="password-save"
                disabled={busy}
                onClick={() => void savePassword()}
              >
                修改密码
              </button>
              <p className="panel-hint">修改成功后其他设备会退出登录，当前设备保持登录。</p>
            </section>
          ) : null}

          {profile.role === 'admin' ? (
            <section className="panel" data-testid="admin-entry-card">
              <header className="panel-head">
                <h3>用户管理</h3>
                <span className="panel-meta">管理员</span>
              </header>
              <p className="panel-hint">
                查看用户列表、禁用或启用账号、强制下线。禁用会立即失效登录与在线连接。
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onNavigate('/admin/users')}
              >
                打开用户管理
              </button>
            </section>
          ) : null}

          <section className="panel" data-testid="sessions-card">
            <header className="panel-head">
              <h3>会话与设备</h3>
              <span className="panel-meta">{sessions.length} 台</span>
            </header>
            <p className="panel-hint">
              设备名来自浏览器标识，位置暂不采集；列表不会显示令牌或精确 IP。
            </p>
            <ul className="device-list">
              {sessions.map((session) => (
                <li className="device-row" data-testid="session-row" key={session.id}>
                  <div className="device-main">
                    <span className="device-label">{session.uaLabel}</span>
                    {session.current ? <Badge tone="success">本机</Badge> : null}
                    <span className="panel-meta">
                      最近活跃 {relativeTime(session.lastActiveAt)}
                    </span>
                  </div>
                  {session.current ? (
                    <span className="panel-meta">当前会话</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid="session-logout"
                      disabled={busy}
                      onClick={() => void removeSession(session.id)}
                    >
                      退出
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {others.length === 0 ? (
              <p className="panel-hint" data-testid="only-current-device">
                {AUTH_COPY.onlyCurrentDevice}
              </p>
            ) : confirmOthers ? (
              <div className="confirm-row" data-testid="logout-others-confirm">
                <span>{AUTH_COPY.logoutOthersConfirm}</span>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => void logoutOthers()}
                >
                  确认退出
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setConfirmOthers(false)}
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="logout-others"
                disabled={busy}
                onClick={() => setConfirmOthers(true)}
              >
                登出其他设备
              </button>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

interface UpgradeProps {
  nickname: string;
  busy: boolean;
  onUpgraded: (recoveryCode: string) => Promise<void>;
}

/** 游客升级：同一行 UPDATE，不换 user_id（§2.15.1）。 */
function UpgradeCard({ nickname, busy, onUpgraded }: UpgradeProps) {
  const [name, setName] = useState(nickname);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = async () => {
    const next: FieldErrors = {};
    if (name.trim().length < 2 || name.trim().length > 16) next.nickname = AUTH_COPY.nicknameRule;
    if (!isEmail(email)) next.email = AUTH_COPY.emailRule;
    if (password.length < 10) next.password = AUTH_COPY.passwordRule;
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const result = await api.upgrade(name.trim(), email.trim(), password);
    if (!result.ok) {
      if (result.error.code === 'NICKNAME_TAKEN') setErrors({ nickname: '该昵称已被使用' });
      else if (result.error.code === 'EMAIL_TAKEN') setErrors({ email: '该邮箱已注册' });
      else setErrors({ form: textOf(result.error) });
      return;
    }
    setPassword('');
    await onUpgraded(result.recoveryCode);
  };

  return (
    <section className="panel" data-testid="upgrade-card">
      <header className="panel-head">
        <h3>升级为账号</h3>
        <Badge tone="info">游客</Badge>
      </header>
      <p className="panel-hint">{AUTH_COPY.guestUpgradeHint}</p>
      <label className="field">
        <span>昵称</span>
        <input
          data-testid="upgrade-nickname"
          value={name}
          maxLength={16}
          onChange={(event) => setName(event.target.value)}
        />
        {errors.nickname ? <span className="hint-danger">{errors.nickname}</span> : null}
      </label>
      <label className="field">
        <span>邮箱</span>
        <input
          data-testid="upgrade-email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        {errors.email ? <span className="hint-danger">{errors.email}</span> : null}
      </label>
      <label className="field">
        <span>密码</span>
        <input
          data-testid="upgrade-password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {errors.password ? <span className="hint-danger">{errors.password}</span> : null}
      </label>
      {errors.form ? <p className="error-note">{errors.form}</p> : null}
      <button
        type="button"
        className="btn btn-primary"
        data-testid="upgrade-submit"
        disabled={busy}
        onClick={() => void submit()}
      >
        升级并设置凭据
      </button>
    </section>
  );
}
