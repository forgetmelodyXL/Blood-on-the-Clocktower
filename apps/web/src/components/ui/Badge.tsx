import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'dead';

interface Props {
  children: ReactNode;
  tone?: BadgeTone;
  title?: string;
  testId?: string;
}

export function Badge({ children, tone = 'neutral', title, testId }: Props) {
  return (
    <span className={`badge badge-${tone}`} title={title} data-testid={testId}>
      {children}
    </span>
  );
}
