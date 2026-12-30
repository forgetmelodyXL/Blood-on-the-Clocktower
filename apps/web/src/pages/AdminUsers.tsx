import { useCallback, useEffect, useState } from 'react';
import * as api from '../api';
import { Badge } from '../components/ui/Badge';
import { ADMIN_COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';

interface Props {
  onNavigate: (path: string) => void;
}

type Status = 'all' | 'active' | 'disabled';
type ActionKind = 'disable' | 'enable' | 'logout';

interface Pending {
  kind: ActionKind;
  user: api.AdminUser;
}

function dateOf(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function relativeTime(ts: number | null): string {
  if (!ts) return '从未登录';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

const ACTION_TITLE: Record<ActionKind, (nickname: string) => string> = {
  disable: (nickname) => `禁用「${nickname}」？`,
  enable: (nickname) => `启用「${nickname}」？`,
  logout: (nickname) => `强制下线「${nickname}」？`,
};

/**
 * 用户管理（§2.20 / 设计 §20）：只读列表 + 禁用 / 启用 / 强制下线。
 * 前端隐藏入口不算防护：非管理员直接访问由服务端 403，页面整页兜底。
 */
export function AdminUsers({ onNavigate }: Props) {
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [checking, setChecking] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [users, setUsers] = useState<api.AdminUser[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [status, setStatus] = useState<Status>('all');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      const result = await api.authMe();
      setChecking(false);
      if (!result.ok) {
        // 未登录也走整页 403：不跳登录、不暴露任何列表信息（设计 §20.6）。
        if (
          result.error.code === 'AUTH_REQUIRED' ||
          result.error.code === 'ADMIN_REQUIRED' ||
          result.error.code === 'AUTH_FORBIDDEN'
        ) {
          setForbidden(true);
          return;
        }
        setAuthError(textOf(result.error));
        return;
      }
      setMe(result.user);
      if (result.user.role !== 'admin') setForbidden(true);
    })();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  const load = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setLoadError(null);
      const result = await api.listAdminUsers({
        q: debouncedQ || undefined,
        status,
        cursor,
        limit: 20,
      });
      setLoading(false);
      if (!result.ok) {
        if (result.error.code === 'ADMIN_REQUIRED' || result.error.code === 'AUTH_FORBIDDEN') {
          setForbidden(true);
          return;
        }
        setLoadError(textOf(result.error));
        return;
      }
      setUsers(result.users);
      setNextCursor(result.nextCursor);
    },
    [debouncedQ, status],
  );

  useEffect(() => {
    if (checking || forbidden || !me) return;
    setCursorStack([]);
    void load(undefined);
  }, [checking, forbidden, me, load]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 2_400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const nextPage = () => {
    if (!nextCursor) return;
    setCursorStack((stack) => [...stack, nextCursor]);
    void load(nextCursor);
  };

  const prevPage = () => {
    if (cursorStack.length === 0) return;
    const stack = cursorStack.slice(0, -1);
    setCursorStack(stack);
    void load(stack[stack.length - 1]);
  };

  const openAction = (kind: ActionKind, user: api.AdminUser) => {
    setPending({ kind, user });
    setReason('');
    setDialogError(null);
  };

  const reasonLength = [...reason.trim()].length;
  const reasonValid = reasonLength >= 2 && reasonLength <= 100;

  const submitAction = async () => {
    if (!pending) return;
    if (pending.kind === 'disable' && !reasonValid) {
      setDialogError(ADMIN_COPY.reasonRule);
      return;
    }
    setSaving(true);
    setDialogError(null);
    try {
      const { kind, user } = pending;
      if (kind === 'disable') {
        const result = await api.disableUser(user.id, reason.trim());
        if (!result.ok) {
          setDialogError(textOf(result.error));
          return;
        }
        setUsers((list) =>
          (list ?? []).map((item) =>
            item.id === user.id
              ? {
                  ...item,
                  status: 'disabled',
                  disabledAt: Date.now(),
                  disabledReason: reason.trim(),
                  sessionCount: 0,
                }
              : item,
          ),
        );
        setNotice(`已禁用「${user.nickname}」`);
      } else if (kind === 'enable') {
        const result = await api.enableUser(user.id);
        if (!result.ok) {
          setDialogError(textOf(result.error));
          return;
        }
        setUsers((list) =>
          (list ?? []).map((item) =>
            item.id === user.id
              ? { ...item, status: 'active', disabledAt: null, disabledReason: null }
              : item,
          ),
        );
        setNotice(`已启用「${user.nickname}」`);
      } else {
        const result = await api.forceLogoutUser(user.id);
        if (!result.ok) {
          setDialogError(textOf(result.error));
          return;
        }
        setUsers((list) =>
          (list ?? []).map((item) => (item.id === user.id ? { ...item, sessionCount: 0 } : item)),
        );
        setNotice(`已强制下线「${user.nickname}」（${result.revokedSessions} 个会话）`);
      }
      setPending(null);
    } finally {
      setSaving(false);
    }
  };

  if (checking) {
    return (
      <main className="admin-page">
        <p className="panel-hint">正在校验权限…</p>
      </main>
    );
  }

  if (forbidden) {
    return (
      <main className="admin-page">
        <div className="panel admin-empty" data-testid="admin-forbidden">
          <h1>{ADMIN_COPY.forbiddenTitle}</h1>
          <p className="panel-hint">{ADMIN_COPY.forbiddenHint}</p>
          <div className="row-gap">
            {me ? null : (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onNavigate('/login?next=/admin/users')}
              >
                去登录
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/hall')}>
              返回大厅
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (authError || !me) {
    return (
      <main className="admin-page">
        <div className="panel admin-empty" data-testid="admin-error">
          <h1>无法加载用户管理</h1>
          <p className="panel-hint">{authError ?? '请稍后重试。'}</p>
          <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/hall')}>
            返回大厅
          </button>
        </div>
      </main>
    );
  }

  const hasFilter = Boolean(debouncedQ) || status !== 'all';

  return (
    <main className="admin-page">
      <header className="admin-topbar">
        <button
          type="button"
          className="brand brand-button"
          onClick={() => onNavigate('/hall')}
          aria-label="返回大厅"
        >
          <span className="brand-mark">染</span>
          <span className="brand-name">钟楼谜团</span>
        </button>
        <span className="admin-topbar-title">用户管理</span>
        <span className="admin-topbar-me">{me.nickname}</span>
      </header>

      <header className="admin-head">
        <div>
          <h1>{ADMIN_COPY.title}</h1>
          <p className="panel-hint">{ADMIN_COPY.subtitle}</p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="admin-refresh"
          disabled={loading}
          onClick={() => void load(cursorStack[cursorStack.length - 1])}
        >
          刷新
        </button>
      </header>

      <div className="admin-toolbar">
        <input
          className="admin-search"
          type="search"
          value={q}
          placeholder="搜索昵称或邮箱"
          data-testid="admin-search"
          onChange={(event) => setQ(event.target.value)}
        />
        <div className="segmented" role="tablist" aria-label="状态筛选">
          {(
            [
              ['all', '全部'],
              ['active', '正常'],
              ['disabled', '已禁用'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={status === key}
              className={status === key ? 'is-active' : ''}
              data-testid={`admin-filter-${key}`}
              onClick={() => setStatus(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="admin-count">{users === null ? '' : `${users.length} 位用户`}</span>
      </div>

      {notice ? (
        <p className="inline-success admin-notice" role="status">
          {notice}
        </p>
      ) : null}

      {loadError ? (
        <div className="panel admin-empty" data-testid="admin-error">
          <p>{loadError}</p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void load(cursorStack[cursorStack.length - 1])}
          >
            重试
          </button>
        </div>
      ) : loading && users === null ? (
        <div className="admin-table" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, index) => (
            <div className="admin-row admin-skeleton" key={index}>
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-line" />
            </div>
          ))}
        </div>
      ) : users && users.length === 0 ? (
        <div className="panel admin-empty" data-testid="admin-empty">
          <h2>{hasFilter ? ADMIN_COPY.emptyFilter : ADMIN_COPY.emptyTitle}</h2>
          {hasFilter ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setQ('');
                setDebouncedQ('');
                setStatus('all');
              }}
            >
              清除筛选
            </button>
          ) : (
            <p className="panel-hint">{ADMIN_COPY.emptyHint}</p>
          )}
        </div>
      ) : (
        <>
          <div className="admin-table" data-testid="admin-users" role="table" aria-label="用户列表">
            <div className="admin-row admin-head-row" role="row">
              <span role="columnheader">用户</span>
              <span role="columnheader">邮箱</span>
              <span role="columnheader">注册时间</span>
              <span role="columnheader">状态</span>
              <span role="columnheader">最后登录</span>
              <span role="columnheader" className="admin-actions-head">
                操作
              </span>
            </div>
            {(users ?? []).map((user) => {
              const isSelf = user.id === me.userId;
              return (
                <div
                  className="admin-row"
                  role="row"
                  key={user.id}
                  data-testid={`admin-user-${user.id}`}
                >
                  <div className="admin-cell admin-user" role="cell">
                    <span className="admin-avatar" aria-hidden="true">
                      {user.nickname.slice(0, 1)}
                    </span>
                    <span className="admin-nickname">{user.nickname}</span>
                    {user.role === 'admin' ? <Badge tone="accent">管理员</Badge> : null}
                    {isSelf ? <Badge tone="neutral">你</Badge> : null}
                  </div>
                  <div className="admin-cell admin-muted" role="cell" data-label="邮箱">
                    {user.emailMasked ?? '—'}
                  </div>
                  <div className="admin-cell admin-muted" role="cell" data-label="注册">
                    {dateOf(user.createdAt)}
                  </div>
                  <div className="admin-cell" role="cell" data-label="状态">
                    <Badge tone={user.status === 'active' ? 'success' : 'neutral'}>
                      {user.status === 'active' ? '正常' : '已禁用'}
                    </Badge>
                    {user.status === 'disabled' && user.disabledReason ? (
                      <span className="admin-reason" title={user.disabledReason}>
                        {user.disabledReason}
                      </span>
                    ) : null}
                  </div>
                  <div className="admin-cell admin-muted" role="cell" data-label="最后登录">
                    {relativeTime(user.lastLoginAt)}
                    {user.sessionCount > 0 ? (
                      <span className="admin-sessions"> · 在线 {user.sessionCount}</span>
                    ) : null}
                  </div>
                  <div className="admin-cell admin-actions" role="cell">
                    {isSelf ? (
                      <span className="admin-self">{ADMIN_COPY.self}</span>
                    ) : (
                      <>
                        {user.status === 'active' ? (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            data-testid={`admin-disable-${user.id}`}
                            onClick={() => openAction('disable', user)}
                          >
                            禁用
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid={`admin-enable-${user.id}`}
                            onClick={() => openAction('enable', user)}
                          >
                            启用
                          </button>
                        )}
                        {user.sessionCount > 0 ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            data-testid={`admin-logout-${user.id}`}
                            onClick={() => openAction('logout', user)}
                          >
                            强制下线
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="admin-pager">
            <span className="panel-hint">
              第 {cursorStack.length + 1} 页{nextCursor ? '' : ' · 已到最后一页'}
            </span>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="admin-prev"
                disabled={cursorStack.length === 0 || loading}
                onClick={prevPage}
              >
                上一页
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="admin-next"
                disabled={!nextCursor || loading}
                onClick={nextPage}
              >
                下一页
              </button>
            </div>
          </div>
        </>
      )}

      {pending ? (
        <div
          className="modal-scrim"
          role="presentation"
          onClick={() => {
            if (!saving) setPending(null);
          }}
        >
          <div
            className="modal admin-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={ACTION_TITLE[pending.kind](pending.user.nickname)}
            data-testid="admin-confirm"
            onClick={(event) => event.stopPropagation()}
          >
            <p className="admin-dialog-eyebrow">
              {pending.user.nickname} · {pending.user.emailMasked ?? '无邮箱'}
            </p>
            <h3>{ACTION_TITLE[pending.kind](pending.user.nickname)}</h3>
            <p className="panel-hint">
              {pending.kind === 'disable'
                ? ADMIN_COPY.disableImpact(pending.user.sessionCount)
                : pending.kind === 'enable'
                  ? ADMIN_COPY.enableImpact
                  : ADMIN_COPY.logoutImpact(pending.user.sessionCount)}
            </p>
            {pending.kind === 'disable' ? (
              <label className="field">
                {ADMIN_COPY.reasonLabel}
                <textarea
                  value={reason}
                  rows={3}
                  maxLength={140}
                  placeholder={ADMIN_COPY.reasonPlaceholder}
                  data-testid="admin-reason"
                  onChange={(event) => setReason(event.target.value)}
                />
                <span className="panel-hint">{reasonLength} / 100</span>
              </label>
            ) : null}
            {dialogError ? (
              <p className="inline-error" data-testid="admin-dialog-error">
                {dialogError}
              </p>
            ) : null}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                autoFocus
                disabled={saving}
                onClick={() => setPending(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="admin-confirm-submit"
                disabled={saving || (pending.kind === 'disable' && !reasonValid)}
                onClick={() => void submitAction()}
              >
                {saving ? '处理中…' : '确认'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
