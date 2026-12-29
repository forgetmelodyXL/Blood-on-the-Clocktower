import { useEffect, useState } from 'react';
import type { GameTimer, TimerKind } from '@botc/contracts';
import { clockOf } from '../../lib/format';

const TIMER_LABEL: Record<TimerKind, string> = {
  discussion: '讨论',
  vote: '投票',
  night: '夜晚',
};

interface Props {
  timer: GameTimer | null;
  offset: number;
  busy: boolean;
  offline: boolean;
  onStart: (seconds: number) => void;
  onClear: () => void;
}

/** 计时器：只存服务端截止时间，剩余秒数用 `serverNow` 校准（重连重算）。 */
export function Timer({ timer, offset, busy, offline, onStart, onClear }: Props) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!timer) return;
    const handle = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(handle);
  }, [timer]);

  const seconds = timer ? Math.ceil(Math.max(0, timer.endsAt - (now - offset)) / 1000) : 0;

  return (
    <section className="panel st-card">
      <header className="panel-head">
        <h3>计时器</h3>
        {timer ? <span className="panel-meta">{TIMER_LABEL[timer.kind]}</span> : null}
      </header>
      <p className={`timer-value ${timer ? '' : 'is-idle'}`} data-testid="timer">
        {timer ? clockOf(seconds * 1000) : '未开始'}
      </p>
      <p className="panel-hint">存服务端截止时间戳，重连后自动重算。</p>
      <div className="row-gap">
        <button
          type="button"
          className="btn btn-sm"
          data-testid="timer-start"
          disabled={busy || offline}
          onClick={() => onStart(300)}
        >
          开始 5 分钟
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="timer-clear"
          disabled={busy || offline || !timer}
          onClick={onClear}
        >
          清除
        </button>
      </div>
    </section>
  );
}
