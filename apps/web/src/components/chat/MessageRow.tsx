import type { ChatMessage, GameView } from '@botc/contracts';
import { initialOf, seatLabel, timeOf } from '../../lib/format';
import { Badge } from '../ui/Badge';

interface Props {
  message: ChatMessage & { failed?: boolean };
  seat?: GameView['seats'][number] | undefined;
  announce?: boolean;
  onRetry?: () => void;
}

/** 消息行：系统消息居中时代线；公告左金线；死亡玩家灰度并标"已死亡"。 */
export function MessageRow({ message, seat, announce = false, onRetry }: Props) {
  if (message.system) {
    return (
      <li className="message message-system" data-testid={`message-${message.id}`}>
        <span>{message.text}</span>
      </li>
    );
  }

  const name = seat?.nickname ?? seatLabel(message.senderSeat);
  const dead = seat ? !seat.alive : false;

  return (
    <li
      className={`message ${announce ? 'message-announce' : ''} ${dead ? 'is-dead' : ''} ${
        message.failed ? 'is-failed' : ''
      }`}
      data-testid={`message-${message.id}`}
    >
      <span className="message-avatar" aria-hidden="true">
        {initialOf(seat?.nickname ?? (message.senderSeat === null ? '说' : null))}
      </span>
      <div className="message-body">
        <div className="message-head">
          <span className="message-name">{name}</span>
          {message.senderSeat !== null ? (
            <span className="message-seat">{message.senderSeat} 号</span>
          ) : null}
          {dead ? <Badge tone="dead">已死亡</Badge> : null}
          {message.failed ? <Badge tone="danger">未送达</Badge> : null}
          <time className="message-time">{timeOf(message.at)}</time>
        </div>
        <p className="message-text">{message.text}</p>
        {message.failed && onRetry ? (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            重试
          </button>
        ) : null}
      </div>
    </li>
  );
}
