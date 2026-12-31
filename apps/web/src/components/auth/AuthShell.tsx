import type { ReactNode } from 'react';

interface Props {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
  /** 恢复码等一次性结果占据主卡时，隐藏表单的标题语义仍保持一致。 */
  testId?: string;
}

/**
 * 账号三页共用外壳（设计 §15.6）：桌面左右分栏，窄屏隐藏左侧品牌块，
 * 表单卡片宽度 360–420，首屏可见。
 */
export function AuthShell({ title, subtitle, children, footer, testId }: Props) {
  return (
    <main className="auth-page">
      <aside className="auth-brand">
        <p className="auth-eyebrow">BLOOD ON THE CLOCKTOWER</p>
        <h1>染·钟楼谜团</h1>
        <p className="auth-tagline">数字魔典 + 通讯层：说书人掌握真相，玩家只看到自己该看到的。</p>
        <ul className="auth-points">
          <li>房间可以随便逛，建房、入座与旁观需要登录账号。</li>
          <li>昵称是桌面上的名字，用户名用于登录且不可修改。</li>
          <li>邮箱可选，在玩家主页绑定后可作为第二个登录方式。</li>
        </ul>
      </aside>
      <section className="auth-panel panel" data-testid={testId}>
        <header className="auth-panel-head">
          <h2>{title}</h2>
          <p className="panel-hint">{subtitle}</p>
        </header>
        {children}
        {footer ? <footer className="auth-footer">{footer}</footer> : null}
      </section>
    </main>
  );
}
