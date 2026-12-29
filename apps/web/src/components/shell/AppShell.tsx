import { useState, type ReactNode } from 'react';

interface Props {
  mode: 'lobby' | 'st' | 'player' | 'spectator';
  topbar: ReactNode;
  phasebar?: ReactNode;
  banner?: ReactNode;
  left?: ReactNode;
  center: ReactNode;
  right?: ReactNode;
}

/**
 * 三种 shell 共用一套骨架：顶栏 / 阶段条 / 断线横幅 / 三栏。
 * `arena` 必须 `min-height: 0`，否则中栏不能独立滚动（§3.2）。
 * 窄屏下右栏收为底部抽屉，由固定操作条唤出。
 */
export function AppShell({ mode, topbar, phasebar, banner, left, center, right }: Props) {
  const [actionsOpen, setActionsOpen] = useState(false);
  return (
    <div className={`shell shell-${mode}`} data-mode={mode}>
      {topbar}
      {phasebar}
      {banner}
      <div className="arena">
        {left ? <aside className="rail rail-left">{left}</aside> : null}
        <main className="center">{center}</main>
        {right ? (
          <>
            {actionsOpen ? (
              <button
                type="button"
                className="mobile-scrim"
                aria-label="关闭操作"
                onClick={() => setActionsOpen(false)}
              />
            ) : null}
            <aside className={`rail rail-right ${actionsOpen ? 'is-open' : ''}`}>
              <div className="mobile-drawer-head">
                <span>当前阶段操作</span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setActionsOpen(false)}
                >
                  收起
                </button>
              </div>
              {right}
            </aside>
            <button
              type="button"
              className="mobile-action-bar"
              data-testid="open-actions"
              aria-expanded={actionsOpen}
              onClick={() => setActionsOpen(true)}
            >
              <span>当前阶段操作</span>
              <span aria-hidden="true">展开</span>
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
