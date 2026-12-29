import type { GameView } from '@botc/contracts';
import type { ReactNode } from 'react';
import { initialOf } from '../../lib/format';
import { TokenChip } from './TokenChip';

type Seat = GameView['seats'][number];

export interface SeatPosition {
  left: string;
  top: string;
}

interface Props {
  seat: Seat;
  density: 'compact' | 'normal' | 'full';
  isSelf: boolean;
  active?: boolean;
  whisper?: boolean;
  /** 40px 紧凑卡：死亡角标优先，右下状态点最多 1 个。 */
  dense?: boolean;
  position?: SeatPosition;
  onSelect?: (seat: number) => void;
  canTakeSeat?: boolean;
  onTakeSeat?: (seat: number) => void;
  actions?: ReactNode;
}

/** 说书人座位才有的真实角色键；玩家视图里这个键不存在（I2）。 */
function roleOf(seat: Seat): { nameZh: string; team: string } | null {
  if (!('trueRole' in seat)) return null;
  return seat.trueRole ? { nameZh: seat.trueRole.nameZh, team: seat.trueRole.team } : null;
}

/**
 * 座位卡：号在左上、亡在右上、状态点在右下（提名 → 耳语 → 离线，最多 2 个）。
 * 死亡用灰度 + "亡" + 隐藏文本表达；自己用 1px 金色内描边。
 */
export function SeatCard({
  seat,
  density,
  isSelf,
  active = false,
  whisper = false,
  dense = false,
  position,
  onSelect,
  canTakeSeat = false,
  onTakeSeat,
  actions,
}: Props) {
  const occupied = seat.nickname !== null;
  const role = roleOf(seat);
  const tokens = 'tokens' in seat ? seat.tokens : [];
  const statusList = [
    seat.nominatedToday ? { className: 'flag-nominated', title: '今日已被提名' } : null,
    whisper ? { className: 'flag-whisper', title: '耳语中' } : null,
    occupied && !seat.connected ? { className: 'flag-offline', title: '离线' } : null,
  ]
    .filter((item): item is { className: string; title: string } => item !== null)
    .slice(0, dense ? 1 : 2);
  // 40px 卡：死亡角标优先级最高，出现死亡时不再画右下状态点。
  const statuses = seat.alive ? statusList : dense ? [] : statusList;
  const classes = [
    'seat-card',
    `density-${density}`,
    occupied ? 'is-occupied' : 'is-empty',
    seat.alive ? '' : 'is-dead',
    isSelf ? 'is-self' : '',
    active ? 'is-active' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      className={classes}
      style={position ? { left: position.left, top: position.top } : undefined}
      data-testid={`seat-${seat.index}`}
      data-seat={seat.index}
      onClick={() => onSelect?.(seat.index)}
    >
      <span className="seat-index">{seat.index}</span>
      {!seat.alive ? (
        <span className="seat-dead flag-dead" title="已死亡">
          亡
        </span>
      ) : null}
      <span className="seat-avatar" aria-hidden="true">
        {occupied ? initialOf(seat.nickname) : '+'}
      </span>
      <span className="seat-nick">{seat.nickname ?? '空座'}</span>

      {role && density !== 'compact' ? (
        <span className={`seat-role team-${role.team}`} title={role.nameZh}>
          {role.nameZh}
        </span>
      ) : null}

      <span className="seat-status">
        {statuses.map((status) => (
          <span
            key={status.className}
            className={`status-dot flag ${status.className}`}
            title={status.title}
            aria-label={status.title}
          />
        ))}
      </span>

      {tokens.length > 0 ? (
        <span className="seat-tokens">
          {tokens.map((token, index) => (
            <TokenChip key={`${token.kind}-${index}`} token={token} />
          ))}
        </span>
      ) : null}

      {canTakeSeat && !occupied ? (
        <button
          type="button"
          className="seat-take"
          data-testid={`seat-take-${seat.index}`}
          aria-label={`坐到 ${seat.index} 号`}
          onClick={(event) => {
            event.stopPropagation();
            onTakeSeat?.(seat.index);
          }}
        >
          坐下
        </button>
      ) : null}

      {actions ? <span className="seat-actions">{actions}</span> : null}
      {!seat.alive ? <span className="sr-only">已死亡</span> : null}
    </article>
  );
}
