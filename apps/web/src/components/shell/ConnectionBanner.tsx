import { useEffect, useRef, useState } from 'react';
import { COPY } from '../../lib/copy';
import type { ConnectionStatus } from './TopBar';

interface Props {
  status: ConnectionStatus;
  retryCount: number;
  nextRetryAt: number | null;
  onRetry: () => void;
}

/** 断线横幅：常驻在阶段条之后、arena 之前，z-index 高于抽屉（--z-banner）。 */
export function ConnectionBanner({ status, retryCount, nextRetryAt, onRetry }: Props) {
  const [restored, setRestored] = useState(false);
  const previous = useRef(status);

  useEffect(() => {
    if (previous.current !== 'online' && status === 'online') {
      setRestored(true);
      const timer = window.setTimeout(() => setRestored(false), 3_000);
      previous.current = status;
      return () => window.clearTimeout(timer);
    }
    previous.current = status;
  }, [status]);

  if (status === 'online' && !restored) return null;
  const offline = status !== 'online';
  const seconds = nextRetryAt ? Math.max(0, Math.ceil((nextRetryAt - Date.now()) / 1000)) : null;

  return (
    <div
      className={`connection-banner ${offline ? 'is-offline' : 'is-restored'}`}
      role="status"
      data-testid="connection-banner"
    >
      <span className="connection-banner-text">
        {offline
          ? `${COPY.reconnecting}${retryCount > 0 ? `（第 ${retryCount} 次）` : ''}`
          : COPY.connectionRestored}
        {offline ? '：已读信息仍可查看，写操作已暂停。' : '：可继续操作，未送达的草稿可重新发送。'}
        {offline && seconds !== null ? ` 下次重试 ${seconds}s` : ''}
      </span>
      {offline ? (
        <button className="btn btn-sm" onClick={onRetry}>
          立即重试
        </button>
      ) : null}
    </div>
  );
}
