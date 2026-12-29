import type { ReactNode } from 'react';

interface Props {
  title: string;
  hint?: string;
  action?: ReactNode;
  testId?: string;
}

/** 空态三件套：说明当前为空 + 告诉下一步做什么 + 给一个动作。 */
export function EmptyState({ title, hint, action, testId }: Props) {
  return (
    <div className="empty-state" data-testid={testId}>
      <p className="empty-title">{title}</p>
      {hint ? <p className="empty-hint">{hint}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}
