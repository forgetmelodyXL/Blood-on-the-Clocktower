import { useState } from 'react';
import type { NightEntry, NightStep, StGameView } from '@botc/contracts';
import { EmptyState } from '../ui/EmptyState';

interface Props {
  queue: NightStep[];
  log: NightEntry[];
  seats: StGameView['seats'];
  day: number;
}

/** 夜序队列：序号 / 角色与座位 / 提示 / 状态；已完成项可展开复查记录。 */
export function NightQueue({ queue, log, seats, day }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const done = queue.filter((step) => step.status !== 'pending').length;
  const currentId = queue.find((step) => step.status === 'pending')?.id ?? null;

  const roleName = (roleId: string) => {
    const seat = seats.find((item) => 'trueRole' in item && item.trueRole?.id === roleId);
    return seat && 'trueRole' in seat && seat.trueRole ? seat.trueRole.nameZh : roleId;
  };

  return (
    <section className="panel night-queue" data-testid="night-queue">
      <header className="panel-head">
        <h3>第 {day} 夜 · 夜序</h3>
        <span className="panel-meta" data-testid="night-progress">
          进行中 {done} / {queue.length}
        </span>
      </header>

      {queue.length === 0 ? (
        <EmptyState title="本夜无角色需要唤醒" hint="剧本里没有夜间行动角色，可直接进入黎明。" />
      ) : (
        <ol className="night-list">
          {queue.map((step, index) => {
            const isCurrent = step.id === currentId;
            const entry = log.find((item) => item.id === step.id);
            return (
              <li
                key={step.id}
                className={`night-row ${isCurrent ? 'is-current' : ''} ${
                  step.status !== 'pending' ? 'is-done' : ''
                }`}
                data-testid={`night-step-${index}`}
              >
                <span className="night-order">{String(index + 1).padStart(2, '0')}</span>
                <div className="night-body">
                  <p className="night-title">
                    <strong>{roleName(step.roleId)}</strong>
                    {step.seatIndex !== null ? <span> · {step.seatIndex} 号</span> : null}
                  </p>
                  <p className="night-prompt">{step.prompt ?? '按角色能力执行'}</p>
                  {expanded === step.id ? (
                    <p className="night-note" data-testid={`night-log-${index}`}>
                      记录：{entry?.text || '未填写记录'}
                    </p>
                  ) : null}
                </div>
                <span className={`night-status is-${step.status}`}>
                  {step.status === 'pending' ? (isCurrent ? '当前' : '待处理') : '✓ 已记录'}
                </span>
                {step.status !== 'pending' ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setExpanded(expanded === step.id ? null : step.id)}
                  >
                    {expanded === step.id ? '收起' : '复查'}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      <p className="panel-hint">顺序与是否唤醒由剧本数据驱动。</p>
    </section>
  );
}
