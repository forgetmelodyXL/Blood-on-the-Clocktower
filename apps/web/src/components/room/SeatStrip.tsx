import type { GameView } from '@botc/contracts';

type Seat = GameView['seats'][number];

export type SeatChip = Pick<Seat, 'index' | 'nickname' | 'alive' | 'connected' | 'nominatedToday'>;

interface Props {
  seats: readonly SeatChip[];
  /** T2 座位条只有一个入口：打开魔典抽屉。 */
  onOpen: () => void;
}

/**
 * T2 座位条（§2.3）：44 命中 chip + 席位号 + 状态点，横向滚动。
 * 左栏塌陷后仍能一眼看到谁坐着、谁死了、谁被提名，详情进魔典抽屉。
 */
export function SeatStrip({ seats, onOpen }: Props) {
  return (
    <div className="seat-strip" data-testid="seat-strip" role="list" aria-label="座位条">
      {seats.map((seat) => {
        const classes = ['seat-chip', seat.nickname ? '' : 'is-empty', seat.alive ? '' : 'is-dead']
          .filter(Boolean)
          .join(' ');
        return (
          <button
            key={seat.index}
            type="button"
            className={classes}
            role="listitem"
            data-testid={`seat-chip-${seat.index}`}
            data-hit
            aria-label={`${seat.index} 号 ${seat.nickname ?? '空座'}`}
            onClick={onOpen}
          >
            <span className="seat-chip-index">{seat.index}</span>
            <span className="seat-chip-nick">{seat.nickname ?? '空座'}</span>
            <span className="seat-chip-dots" aria-hidden="true">
              {seat.nominatedToday ? <span className="seat-chip-dot is-nominated" /> : null}
              {seat.nickname && !seat.connected ? (
                <span className="seat-chip-dot is-offline" />
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
