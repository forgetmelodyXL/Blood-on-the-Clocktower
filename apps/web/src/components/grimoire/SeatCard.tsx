import type { GameView } from '@botc/contracts';
import type { CSSProperties, ReactNode } from 'react';
import { initialOf } from '../../lib/format';
import { TokenChip } from './TokenChip';
import type { RingDensity } from './ringLayout';

type Seat = GameView['seats'][number];

interface Props {
  seat: Seat;
  /** 卡内密度由 --seat-size 派生（§4.3.2），不再按视口切。 */
  density: RingDensity;
  /** 环上的序号，定位完全由 CSS 用 --i / --n 计算（§4.3.3）。 */
  index: number;
  isSelf: boolean;
  active?: boolean;
  whisper?: boolean;
  /** 说书人视图且 S ≥ 56 才在卡内显示真实角色名。 */
  showRole?: boolean;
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
 * 座位卡：固定 S×S + 裁切，内容只做"少显示"（§4.3.2 / §6.5）。
 * 号在左上、亡在右上、状态点在右下；昵称单行省略，完整昵称走 aria-label。
 */
export function SeatCard({
  seat,
  density,
  index,
  isSelf,
  active = false,
  whisper = false,
  showRole = false,
  onSelect,
  canTakeSeat = false,
  onTakeSeat,
  actions,
}: Props) {
  const occupied = seat.nickname !== null;
  const role = showRole ? roleOf(seat) : null;
  const tokens = 'tokens' in seat ? seat.tokens : [];
  const statusList = [
    seat.nominatedToday ? { className: 'flag-nominated', title: '今日已被提名' } : null,
    whisper ? { className: 'flag-whisper', title: '耳语中' } : null,
    occupied && !seat.connected ? { className: 'flag-offline', title: '离线' } : null,
  ].filter((item): item is { className: string; title: string } => item !== null);
  // 44/48 卡只留一个状态点，死亡角标优先级最高。
  const statuses = seat.alive ? statusList.slice(0, density === 'compact' ? 1 : 2) : [];
  const label = `${seat.index} 号 ${seat.nickname ?? '空座'}${
    role ? `（${role.nameZh}）` : ''
  }${seat.alive ? '' : '（已死亡）'}`;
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
      style={{ '--i': index } as CSSProperties}
      data-testid={`seat-${seat.index}`}
      data-seat={seat.index}
      data-hit
      aria-label={label}
      title={seat.nickname ?? undefined}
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
        density === 'compact' ? (
          // P0-12（规范 v1.1 §11）：紧凑卡只保留 4px"有标记"存在性点，不带类型与数量。
          <span className="seat-token-dot" aria-label="有标记" title="有标记" />
        ) : (
          <span className="seat-tokens">
            {tokens.map((token, tokenIndex) => (
              <TokenChip key={`${token.kind}-${tokenIndex}`} token={token} />
            ))}
          </span>
        )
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
