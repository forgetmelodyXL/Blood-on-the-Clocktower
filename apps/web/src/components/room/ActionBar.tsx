import type { ReactNode } from 'react';

interface Props {
  /** 1–2 个当前阶段主操作；不做可横向滚动的按钮带（§5.3）。 */
  children?: ReactNode;
  onMore?: () => void;
}

/** T1 底部操作条：常驻、整宽均分、走安全区；其余操作进"更多"抽屉。 */
export function ActionBar({ children, onMore }: Props) {
  return (
    <div className="action-bar" data-testid="action-bar">
      {children}
      {onMore ? (
        <button
          type="button"
          className="btn btn-ghost action-bar-more"
          data-testid="open-actions"
          onClick={onMore}
        >
          更多
        </button>
      ) : null}
    </div>
  );
}
