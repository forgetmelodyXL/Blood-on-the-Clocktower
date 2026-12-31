import { useCallback, useEffect, useState } from 'react';
import * as api from '../api';
import { SETUP_COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';

interface Props {
  onNavigate: (path: string) => void;
}

type Step = 'token' | 'db' | 'admin' | 'done' | 'closed';

const STEPS: Array<{ key: string; label: string }> = [
  { key: 'token', label: '安装口令' },
  { key: 'db', label: '数据库' },
  { key: 'admin', label: '管理员' },
  { key: 'done', label: '完成' },
];

const STEP_INDEX: Record<Step, number> = { token: 0, db: 1, admin: 2, done: 3, closed: 3 };

interface DbForm {
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
}

interface AdminForm {
  nickname: string;
  username: string;
  password: string;
  confirm: string;
}

/** 服务端把失败分类放在 `details.reason`，这里只负责翻成可读建议。 */
function dbFailureOf(error: api.ApiError): { text: string; hint: string } {
  const reason = typeof error.details?.reason === 'string' ? error.details.reason : '';
  if (error.code === 'SETUP_DB_NO_CREATE_PERMISSION' || reason === 'permission') {
    return {
      text: SETUP_COPY.dbPermission,
      hint: '可在 1Panel 先创建数据库，再回到本页只跑迁移。',
    };
  }
  if (reason === 'auth') {
    return { text: SETUP_COPY.dbAuthFailed, hint: '密码不会回显，也不会写入浏览器存储。' };
  }
  if (reason === 'version') {
    return { text: SETUP_COPY.dbVersion, hint: '升级 PostgreSQL 后重试，或改用受支持的实例。' };
  }
  if (reason === 'migration' || error.code === 'SETUP_DB_MIGRATION_FAILED') {
    return {
      text: SETUP_COPY.migrationFailed,
      hint: '迁移是顺序执行的：失败步骤停在原处，修复连接后重试不会重复建库。',
    };
  }
  if (reason === 'network' || reason === 'database-missing') {
    return {
      text: SETUP_COPY.dbUnreachable,
      hint: '本机开发请用 127.0.0.1；远程实例确认端口放行与 pg_hba.conf。',
    };
  }
  return { text: textOf(error), hint: '技术细节见下方折叠区。' };
}

const emptyDb: DbForm = {
  host: '127.0.0.1',
  port: '5432',
  database: '',
  user: 'postgres',
  password: '',
  ssl: false,
};

export function Setup({ onNavigate }: Props) {
  const [step, setStep] = useState<Step>('token');
  const [version, setVersion] = useState<string>('');

  const [tokenInput, setTokenInput] = useState('');
  const [token, setToken] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);

  const [db, setDb] = useState<DbForm>(emptyDb);
  const [dbTested, setDbTested] = useState<api.SetupDbTestResult | null>(null);
  const [dbError, setDbError] = useState<{ text: string; hint: string } | null>(null);
  const [dbDetail, setDbDetail] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [migrations, setMigrations] = useState<number | null>(null);
  const [alreadyInitialized, setAlreadyInitialized] = useState(false);

  const [admin, setAdmin] = useState<AdminForm>({
    nickname: '',
    username: '',
    password: '',
    confirm: '',
  });
  const [adminErrors, setAdminErrors] = useState<Record<string, string>>({});
  const [finishing, setFinishing] = useState(false);

  useEffect(() => {
    void (async () => {
      const status = await api.getSetupStatus();
      if (!status.ok) {
        // 正常模式下 /api/setup/status 是 404：入口已关闭，不透露安装细节。
        setStep('closed');
        return;
      }
      setVersion(status.version);
    })();
  }, []);

  const verifyToken = useCallback(async () => {
    const value = tokenInput.trim();
    if (!value) {
      setTokenError(SETUP_COPY.tokenInvalid);
      return;
    }
    setTokenError(null);
    const result = await api.verifySetupToken(value);
    if (!result.ok) {
      setTokenError(
        result.error.code === 'RATE_LIMITED' ? textOf(result.error) : SETUP_COPY.tokenInvalid,
      );
      return;
    }
    setToken(value);
    setStep('db');
  }, [tokenInput]);

  const testDb = async () => {
    setDbError(null);
    setDbDetail(null);
    const port = Number(db.port);
    if (!db.host.trim() || !db.database.trim() || !db.user.trim() || !Number.isInteger(port)) {
      setDbError({ text: '请填写主机、端口、数据库与用户名。', hint: '' });
      return;
    }
    const result = await api.setupDbTest(token, {
      host: db.host.trim(),
      port,
      database: db.database.trim(),
      user: db.user.trim(),
      password: db.password,
      ssl: db.ssl,
    });
    if (!result.ok) {
      setDbTested(null);
      setDbError(dbFailureOf(result.error));
      setDbDetail(result.error.message);
      return;
    }
    setDbTested(result);
  };

  const initDb = async () => {
    if (!dbTested) return;
    setMigrating(true);
    setDbError(null);
    setDbDetail(null);
    try {
      const result = await api.setupDbInit(token);
      if (!result.ok) {
        setDbError(dbFailureOf(result.error));
        setDbDetail(result.error.message);
        return;
      }
      setMigrations(result.migrations);
      setAlreadyInitialized(result.alreadyInitialized === true);
      setStep('admin');
    } finally {
      setMigrating(false);
    }
  };

  const createAdmin = async () => {
    const errors: Record<string, string> = {};
    if (admin.nickname.trim().length < 1 || admin.nickname.trim().length > 20) {
      errors.nickname = '昵称需 1–20 个字符';
    }
    if (!/^[A-Za-z][A-Za-z0-9_]{2,19}$/.test(admin.username.trim())) {
      errors.username = '用户名需 3–20 位字母/数字/下划线，且以字母开头';
    }
    if (admin.password.length < 10 || admin.password.length > 72) {
      errors.password = '密码需 10–72 位';
    }
    if (admin.password !== admin.confirm) {
      errors.confirm = '两次输入的密码不一致';
    }
    setAdminErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setFinishing(true);
    try {
      const created = await api.setupCreateAdmin(token, {
        nickname: admin.nickname.trim(),
        username: admin.username.trim(),
        password: admin.password,
      });
      if (!created.ok) {
        if (created.error.code === 'USERNAME_TAKEN') {
          setAdminErrors({ username: '该用户名已被使用' });
        } else if (created.error.code === 'NICKNAME_TAKEN') {
          setAdminErrors({ nickname: '该昵称已被使用' });
        } else if (created.error.code === 'WEAK_PASSWORD') {
          setAdminErrors({ password: textOf(created.error) });
        } else {
          setAdminErrors({ form: textOf(created.error) });
        }
        return;
      }
      const finished = await api.setupFinish(token);
      if (!finished.ok) {
        setAdminErrors({ form: textOf(finished.error) });
        return;
      }
      setStep('done');
    } finally {
      setFinishing(false);
    }
  };

  if (step === 'closed') {
    return (
      <main className="setup-page">
        <SetupChrome version={version} />
        <section className="setup-shell">
          <div className="panel setup-card" data-testid="setup-closed">
            <h1>安装入口已关闭</h1>
            <p className="panel-hint">{SETUP_COPY.closed}</p>
            <div className="setup-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onNavigate('/login')}
              >
                去登录
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/hall')}>
                进入大厅
              </button>
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="setup-page">
      <SetupChrome version={version} />
      <section className="setup-shell">
        <header className="setup-head">
          <p className="setup-eyebrow">{SETUP_COPY.eyebrow}</p>
          <h1>{SETUP_COPY.title}</h1>
          <p className="panel-hint">{SETUP_COPY.subtitle}</p>
        </header>

        <ol className="setup-stepper" aria-label="安装步骤">
          {STEPS.map((item, index) => {
            const current = STEP_INDEX[step];
            const state = index < current ? 'done' : index === current ? 'current' : 'todo';
            return (
              <li key={item.key} className={`setup-step is-${state}`}>
                <span className="setup-step-dot" aria-hidden="true">
                  {index < current ? '✓' : index + 1}
                </span>
                {item.label}
              </li>
            );
          })}
        </ol>

        <p className="setup-security" role="note">
          {SETUP_COPY.security}
        </p>

        {step === 'token' ? (
          <section className="panel setup-card" data-testid="setup-token">
            <h2>① 安装口令</h2>
            <p className="panel-hint">{SETUP_COPY.noStore}</p>
            <label className="field">
              安装口令
              <input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={tokenInput}
                placeholder={SETUP_COPY.tokenPlaceholder}
                onChange={(event) => setTokenInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void verifyToken();
                }}
              />
            </label>
            {tokenError ? (
              <p className="inline-error" data-testid="setup-token-error">
                {tokenError}
              </p>
            ) : null}
            <div className="setup-actions">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="setup-token-submit"
                onClick={() => void verifyToken()}
              >
                验证并继续
              </button>
            </div>
          </section>
        ) : null}

        {step === 'db' ? (
          <section className="panel setup-card" data-testid="setup-db">
            <h2>② 数据库</h2>
            <p className="panel-hint">数据库口令只用于建立连接，不会回显，也不会写进日志。</p>
            <div className="setup-grid">
              <label className="field">
                主机
                <input
                  data-testid="setup-db-host"
                  value={db.host}
                  autoComplete="off"
                  onChange={(event) => {
                    setDbTested(null);
                    setDb({ ...db, host: event.target.value });
                  }}
                />
              </label>
              <label className="field">
                端口
                <input
                  data-testid="setup-db-port"
                  value={db.port}
                  inputMode="numeric"
                  autoComplete="off"
                  onChange={(event) => {
                    setDbTested(null);
                    setDb({ ...db, port: event.target.value });
                  }}
                />
              </label>
              <label className="field">
                数据库
                <input
                  data-testid="setup-db-name"
                  value={db.database}
                  autoComplete="off"
                  placeholder="botc"
                  onChange={(event) => {
                    setDbTested(null);
                    setDb({ ...db, database: event.target.value });
                  }}
                />
              </label>
              <label className="field">
                用户名
                <input
                  data-testid="setup-db-user"
                  value={db.user}
                  autoComplete="off"
                  onChange={(event) => {
                    setDbTested(null);
                    setDb({ ...db, user: event.target.value });
                  }}
                />
              </label>
              <label className="field setup-field-wide">
                密码
                <input
                  type="password"
                  autoComplete="new-password"
                  data-testid="setup-db-password"
                  value={db.password}
                  onChange={(event) => {
                    setDbTested(null);
                    setDb({ ...db, password: event.target.value });
                  }}
                />
              </label>
            </div>
            <label className="inline">
              <input
                type="checkbox"
                checked={db.ssl}
                onChange={(event) => {
                  setDbTested(null);
                  setDb({ ...db, ssl: event.target.checked });
                }}
              />
              使用 SSL
            </label>

            {dbTested ? (
              <p className="inline-success" data-testid="setup-db-ok">
                ✓ 连接成功 · {dbTested.serverVersion}
                {dbTested.databaseExists ? '' : ' · 数据库不存在，初始化时会自动创建'}
              </p>
            ) : null}
            {dbError ? (
              <div className="inline-error" data-testid="setup-db-error">
                <p>{dbError.text}</p>
                {dbError.hint ? <p className="panel-hint">{dbError.hint}</p> : null}
                {dbDetail ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setDetailOpen((open) => !open)}
                  >
                    {detailOpen ? '收起技术细节' : '技术细节'}
                  </button>
                ) : null}
                {detailOpen && dbDetail ? <pre className="setup-detail">{dbDetail}</pre> : null}
              </div>
            ) : null}

            {migrating ? (
              <div className="setup-progress" data-testid="setup-migrating" role="status">
                <p>{SETUP_COPY.migrating}</p>
                <ul>
                  <li className="is-current">创建数据库</li>
                  <li className="is-current">执行迁移</li>
                  <li className="is-current">写入管理员</li>
                </ul>
                <div className="setup-bar" aria-hidden="true">
                  <span />
                </div>
              </div>
            ) : (
              <div className="setup-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid="setup-db-test"
                  onClick={() => void testDb()}
                >
                  测试连接
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="setup-db-init"
                  disabled={!dbTested}
                  title={dbTested ? undefined : SETUP_COPY.dbTestDisabled}
                  onClick={() => void initDb()}
                >
                  开始建库并迁移
                </button>
              </div>
            )}
            {!dbTested && !migrating ? <p className="panel-hint">{SETUP_COPY.dbTestHint}</p> : null}
          </section>
        ) : null}

        {step === 'admin' ? (
          <section className="panel setup-card" data-testid="setup-admin">
            <h2>③ 超级管理员</h2>
            <p className="panel-hint">{SETUP_COPY.adminHint}</p>
            {alreadyInitialized ? (
              <p className="inline-note">数据库中已有管理员，本次将直接沿用。</p>
            ) : null}
            <div className="setup-grid">
              <label className="field">
                昵称
                <input
                  data-testid="setup-admin-nickname"
                  value={admin.nickname}
                  maxLength={20}
                  onChange={(event) => setAdmin({ ...admin, nickname: event.target.value })}
                />
                {adminErrors.nickname ? (
                  <span className="inline-error">{adminErrors.nickname}</span>
                ) : null}
              </label>
              <label className="field">
                用户名
                <input
                  autoComplete="username"
                  data-testid="setup-admin-username"
                  value={admin.username}
                  maxLength={20}
                  onChange={(event) => setAdmin({ ...admin, username: event.target.value })}
                />
                {adminErrors.username ? (
                  <span className="inline-error">{adminErrors.username}</span>
                ) : null}
              </label>
              <label className="field">
                密码
                <input
                  type="password"
                  autoComplete="new-password"
                  data-testid="setup-admin-password"
                  value={admin.password}
                  onChange={(event) => setAdmin({ ...admin, password: event.target.value })}
                />
                {adminErrors.password ? (
                  <span className="inline-error">{adminErrors.password}</span>
                ) : null}
              </label>
              <label className="field">
                确认密码
                <input
                  type="password"
                  autoComplete="new-password"
                  data-testid="setup-admin-confirm"
                  value={admin.confirm}
                  onChange={(event) => setAdmin({ ...admin, confirm: event.target.value })}
                />
                {adminErrors.confirm ? (
                  <span className="inline-error">{adminErrors.confirm}</span>
                ) : null}
              </label>
            </div>
            {adminErrors.form ? <p className="inline-error">{adminErrors.form}</p> : null}
            <div className="setup-actions">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="setup-admin-submit"
                disabled={finishing}
                onClick={() => void createAdmin()}
              >
                {finishing ? '正在写入配置…' : '创建管理员并完成安装'}
              </button>
            </div>
          </section>
        ) : null}

        {step === 'done' ? (
          <section className="panel setup-card" data-testid="setup-done">
            <h2>✓ {SETUP_COPY.doneTitle}</h2>
            <dl className="setup-summary">
              <div>
                <dt>管理员</dt>
                <dd>{admin.nickname || '已存在'}</dd>
              </div>
              <div>
                <dt>数据库</dt>
                <dd>
                  {db.host}:{db.port}/{db.database}
                </dd>
              </div>
              <div>
                <dt>迁移</dt>
                <dd>{migrations === null ? '已完成' : `${migrations} 个文件`}</dd>
              </div>
            </dl>
            <ul className="setup-tips">
              <li>安装口令文件已删除；服务进程退出后由 systemd 拉起为正常模式。</li>
              <li>安装接口与 /setup 页面之后不再可用。</li>
              <li>服务端只应监听 127.0.0.1:8080，反代与证书请在 1Panel 配置。</li>
            </ul>
            <div className="setup-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onNavigate('/login')}
              >
                去登录
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/hall')}>
                进入大厅
              </button>
            </div>
          </section>
        ) : null}
      </section>
    </main>
  );
}

function SetupChrome({ version }: { version: string }) {
  return (
    <header className="setup-topbar">
      <span className="brand">
        <span className="brand-mark">染</span>
        <span className="brand-name">钟楼谜团</span>
      </span>
      <span className="setup-topbar-meta">
        首次安装{version ? ` · v${version}` : ''} · 未初始化
      </span>
    </header>
  );
}
