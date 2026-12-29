import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { GameView } from '@botc/contracts';
import { SeatCard } from './SeatCard';

type Seat = GameView['seats'][number];

interface Props {
  seats: Seat[];
  view: GameView['me']['view'];
  meSeat: number | null;
  whisperSeats: ReadonlySet<number>;
  day: number;
  phaseLabel: string;
  aliveCount: number;
  activeSeat?: number | null;
  /** wide：等待厅大环；compact：房内左栏紧凑环。 */
  variant?: 'wide' | 'compact';
  canTakeSeat?: (seat: Seat) => boolean;
  onTakeSeat?: (seat: number) => void;
  onSelect?: (seat: number) => void;
  actionsOf?: (seat: Seat) => ReactNode;
}

/**
 * 统一座位环（大厅与房内同一组件）。
 * 房内紧凑环：≤10 座 52、11–15 座 44（栏宽 <320 时 40）；
 * R = D/2 − 30（≤10 座）/ D/2 − 26；>15 座或容器 <260 退 3 列网格。
 */
export function SeatRing({
  seats,
  view,
  meSeat,
  whisperSeats,
  day,
  phaseLabel,
  aliveCount,
  activeSeat,
  variant = 'compact',
  canTakeSeat,
  onTakeSeat,
  onSelect,
  actionsOf,
}: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(360);
  const [narrowViewport, setNarrowViewport] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth || 360);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)');
    const update = () => setNarrowViewport(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const count = seats.length;
  const compact = variant === 'compact';
  const ring = count <= 15 && width >= 260 && !narrowViewport;
  const seatSize = compact ? (count <= 10 ? 52 : width < 290 ? 40 : 44) : count <= 10 ? 72 : 64;
  const radius = ring ? Math.max(70, width / 2 - (count <= 10 ? 30 : 26)) : 0;

  return (
    <>
      <div
        ref={ref}
        className={`seat-ring ${ring ? 'is-ring' : 'is-grid'} ${
          compact ? 'is-compact' : 'is-wide'
        }`}
        style={{ '--seat-size': `${seatSize}px` } as CSSProperties}
        data-testid="seat-ring"
      >
        {ring ? (
          <div className="seat-ring-center" aria-hidden="true">
            <span className="ring-day">第 {day} 天</span>
            <span className="ring-alive">存活 {aliveCount}</span>
            <span className="ring-phase">{phaseLabel}</span>
          </div>
        ) : null}
        {seats.map((seat, index) => {
          const angle = (index / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
          return (
            <SeatCard
              key={seat.index}
              seat={seat}
              density={view === 'st' ? 'full' : 'normal'}
              isSelf={seat.index === meSeat}
              active={seat.index === activeSeat}
              whisper={whisperSeats.has(seat.index)}
              dense={compact && seatSize <= 40}
              position={
                ring
                  ? {
                      left: `calc(50% + ${Math.cos(angle) * radius}px)`,
                      top: `calc(50% + ${Math.sin(angle) * radius}px)`,
                    }
                  : undefined
              }
              canTakeSeat={canTakeSeat?.(seat)}
              onTakeSeat={onTakeSeat}
              onSelect={onSelect}
              actions={actionsOf?.(seat)}
            />
          );
        })}
      </div>
      {!ring ? (
        <p className="ring-adjacency">首尾相邻：1 号 ↔ {count} 号（按就座顺序判定）</p>
      ) : null}
    </>
  );
}
