import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  /** 断线横幅可见时，抽屉整体下移到横幅下方，避免遮住内容。 */
  topInset?: boolean;
  children: ReactNode;
}

/** 右侧抽屉：移动端全宽；遮罩点击与 Esc 关闭。 */
export function Drawer({ open, title, onClose, topInset = false, children }: Props) {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useLayoutEffect(() => {
    if (!open || !topInset) {
      setInset(0);
      return;
    }
    const banner = document.querySelector('.connection-banner');
    if (!banner) {
      setInset(0);
      return;
    }
    const update = () => setInset(banner.getBoundingClientRect().bottom);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(banner);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [open, topInset]);

  if (!open) return null;
  return (
    <div
      className="drawer-layer"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={inset > 0 ? { paddingTop: inset } : undefined}
    >
      <button className="drawer-scrim" aria-label="关闭" onClick={onClose} />
      <aside className="drawer" data-testid="drawer">
        <header className="drawer-head">
          <h2>{title}</h2>
          <button className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}
