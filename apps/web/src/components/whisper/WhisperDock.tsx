import { useEffect, useState } from 'react';
import type { GameView } from '@botc/contracts';
import { COPY } from '../../lib/copy';
import { clockOf } from '../../lib/format';
import { EmptyState } from '../ui/EmptyState';
import { WhisperInvite } from './WhisperInvite';

type WhisperCommand = 'whisper.invite' | 'whisper.accept' | 'whisper.decline' | 'whisper.end';

interface Props {
  view: GameView;
  busy: boolean;
  offline: boolean;
  offset: number;
  onCommand: (type: WhisperCommand, payload: unknown) => void;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/** 耳语坞：状态机 idle / inviting / incoming / active / ended（§5.2）。 */
export function WhisperDock({ view, busy, offline, offset, onCommand }: Props) {
  const meSeat = view.me.seat;
  const [target, setTarget] = useState('');
  const [picking, setPicking] = useState(false);
  const incoming = view.me.invites.filter(
    (invite) => invite.toSeat === meSeat && invite.expiresAt > Date.now() - offset,
  );
  const outgoing = view.me.invites.filter(
    (invite) => invite.fromSeat === meSeat && invite.expiresAt > Date.now() - offset,
  );
  const active = view.me.whisperId
    ? (view.whispers.find((whisper) => whisper.id === view.me.whisperId) ?? null)
    : null;
  const now = useNow(Boolean(active) || incoming.length > 0 || outgoing.length > 0);

  if (meSeat === null) return null;

  if (active) {
    const partner = active.a === meSeat ? active.b : active.a;
    return (
      <section className="panel whisper-dock" data-testid="whisper-panel" data-state="active">
        <h3>耳语</h3>
        <p className="whisper-active" data-testid="whisper-active">
          与 {partner} 号耳语中 · {clockOf(now - (active.startedAt + offset))}
        </p>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="whisper-end"
          disabled={busy || offline}
          onClick={() => onCommand('whisper.end', { whisperId: active.id })}
        >
          结束耳语
        </button>
      </section>
    );
  }

  return (
    <section
      className="panel whisper-dock"
      data-testid="whisper-panel"
      data-state={incoming.length > 0 ? 'incoming' : outgoing.length > 0 ? 'inviting' : 'idle'}
    >
      <h3>耳语</h3>

      {incoming.map((invite) => (
        <WhisperInvite
          key={invite.id}
          fromSeat={invite.fromSeat}
          remainingSeconds={Math.max(0, Math.ceil((invite.expiresAt - (now - offset)) / 1000))}
          busy={busy || offline}
          onAccept={() => onCommand('whisper.accept', { inviteId: invite.id })}
          onDecline={() => onCommand('whisper.decline', { inviteId: invite.id })}
        />
      ))}

      {outgoing.map((invite) => (
        <div key={invite.id} className="whisper-waiting" data-testid="whisper-waiting">
          <span className="whisper-waiting-label">邀请中</span>
          <span>{invite.toSeat} 号 · 等待回应</span>
          <span className="whisper-countdown">
            {clockOf(Math.max(0, invite.expiresAt - (now - offset)))}
          </span>
          <span className="whisper-waiting-hint">30 秒内未回应自动失效</span>
        </div>
      ))}

      {incoming.length === 0 && outgoing.length === 0 ? (
        <>
          {view.settings.whisperVisibility === 'hidden' ? (
            <p className="whisper-note">{COPY.whisperHidden}</p>
          ) : null}
          {view.me.canAct.whisper ? (
            <>
              {picking ? (
                <div className="whisper-picker">
                  <select
                    data-testid="whisper-target"
                    value={target}
                    onChange={(event) => setTarget(event.target.value)}
                  >
                    <option value="">选择对象</option>
                    {view.seats
                      .filter((seat) => seat.index !== meSeat && seat.nickname !== null)
                      .map((seat) => (
                        <option key={seat.index} value={seat.index}>
                          {seat.index} 号 {seat.nickname}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid="whisper-invite"
                    disabled={busy || offline || !target}
                    onClick={() => {
                      onCommand('whisper.invite', { seat: Number(target) });
                      setTarget('');
                      setPicking(false);
                    }}
                  >
                    发起耳语
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="whisper-open"
                  disabled={busy || offline}
                  onClick={() => setPicking(true)}
                >
                  发起耳语
                </button>
              )}
              {view.whispers.length === 0 ? (
                <EmptyState title={COPY.noWhisper} hint="选择一个玩家发起邀请，对方接受后开始。" />
              ) : view.settings.whisperVisibility === 'public' ? (
                <p className="whisper-note" data-testid="whisper-list">
                  进行中：
                  {view.whispers.map((whisper) => `${whisper.a} 号 ↔ ${whisper.b} 号`).join('、')}
                </p>
              ) : null}
            </>
          ) : (
            <p className="whisper-note" data-testid="whisper-disabled">
              当前阶段不能发起耳语（投票/处决/夜晚自动结束）。
            </p>
          )}
        </>
      ) : null}
    </section>
  );
}

interface BarProps {
  view: GameView;
  offset: number;
  busy: boolean;
  offline: boolean;
  onEnd: () => void;
}

/** 顶栏下的耳语进行中细条。 */
export function WhisperBar({ view, offset, busy, offline, onEnd }: BarProps) {
  const active = view.me.whisperId
    ? (view.whispers.find((whisper) => whisper.id === view.me.whisperId) ?? null)
    : null;
  const now = useNow(Boolean(active));
  if (!active || view.me.seat === null) return null;
  const partner = active.a === view.me.seat ? active.b : active.a;
  return (
    <div className="whisper-bar" data-testid="whisper-bar" role="status">
      <span className="whisper-bar-dot" aria-hidden="true" />与 {partner} 号耳语中 ·{' '}
      {clockOf(now - (active.startedAt + offset))}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={busy || offline}
        onClick={onEnd}
      >
        结束
      </button>
    </div>
  );
}
