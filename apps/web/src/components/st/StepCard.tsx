import { useState } from 'react';
import type { NightStep } from '@botc/contracts';

interface Props {
  step: NightStep;
  roleName: string;
  busy: boolean;
  offline: boolean;
  onNext: (note: string) => void;
  onSkip: () => void;
}

/** 右栏当前步骤卡：确认并下一位 / 跳过。备注可留空。 */
export function StepCard({ step, roleName, busy, offline, onNext, onSkip }: Props) {
  const [note, setNote] = useState('');
  return (
    <section className="panel st-card step-card" data-testid="step-card">
      <header className="panel-head">
        <h3>当前唤醒</h3>
        <span className="panel-meta">第 {step.night} 夜</span>
      </header>
      <p className="step-role">
        <strong>{roleName}</strong>
        {step.seatIndex !== null ? <span> · {step.seatIndex} 号</span> : null}
      </p>
      <p className="panel-hint">{step.prompt ?? '按角色能力执行，必要时在下方记录结果。'}</p>
      <label className="field">
        <span>记录（可选）</span>
        <input
          data-testid="night-note"
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
          placeholder="例如：验到 3 号是爪牙"
        />
      </label>
      <div className="row-gap">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="night-next"
          disabled={busy || offline}
          onClick={() => {
            onNext(note.trim());
            setNote('');
          }}
        >
          确认并下一位
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="night-skip"
          disabled={busy || offline}
          onClick={onSkip}
        >
          跳过
        </button>
      </div>
    </section>
  );
}
