import type { AuthUser } from '../../api';
import { COPY } from '../../lib/copy';
import { Badge } from '../ui/Badge';

interface Props {
  me: AuthUser | null;
  /** 回跳目标：保留当前房间码，登录后能回到同一个入口。 */
  next: string;
  onNavigate: (path: string) => void;
}

/**
 * 入口页的账号状态块（设计 §15.1）：大厅只提供"去登录 / 打开主页"的跳转，
 * 不再内嵌注册/登录表单；表单在独立的 /login、/register。
 */
export function AccountPanel({ me, next, onNavigate }: Props) {
  const query = next && next !== '/' ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <section className="panel auth-card" data-testid="account-panel">
      <header className="panel-head">
        <h3>账号</h3>
        {me ? <Badge tone="success">已登录</Badge> : null}
      </header>
      <p className="auth-state" data-testid="account-state">
        {me ? `已登录：${me.nickname}${me.email ? `（${me.email}）` : ''}` : COPY.authRequired}
      </p>

      {me ? (
        <button
          type="button"
          className="btn btn-primary btn-block"
          data-testid="go-account"
          onClick={() => onNavigate('/me')}
        >
          玩家主页
        </button>
      ) : (
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="go-login"
            onClick={() => onNavigate(`/login${query}`)}
          >
            登录
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="go-register"
            onClick={() => onNavigate(`/register${query}`)}
          >
            注册账号
          </button>
        </div>
      )}
      {me ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="go-account-sessions"
          onClick={() => onNavigate('/me')}
        >
          会话与设备
        </button>
      ) : (
        <p className="panel-hint">建房、入座与旁观都需要登录账号；大厅与房间详情可匿名浏览。</p>
      )}
    </section>
  );
}
