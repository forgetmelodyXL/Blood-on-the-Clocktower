import { clockOf } from '../../lib/format';

interface Props {
  fromSeat: number;
  remainingSeconds: number;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

/** 被邀请卡：30s 倒计时；同时只能有一个耳语。 */
export function WhisperInvite({ fromSeat, remainingSeconds, busy, onAccept, onDecline }: Props) {
  return (
    <div className="whisper-invite" data-testid={`invite-${fromSeat}`}>
      <p className="whisper-invite-text">
        <strong>{fromSeat} 号</strong> 想与你耳语
        <span className="whisper-countdown" data-testid="invite-countdown">
          {clockOf(remainingSeconds * 1000)}
        </span>
      </p>
      <div className="whisper-invite-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid={`invite-accept-${fromSeat}`}
          disabled={busy}
          onClick={onAccept}
        >
          接受
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid={`invite-decline-${fromSeat}`}
          disabled={busy}
          onClick={onDecline}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}
