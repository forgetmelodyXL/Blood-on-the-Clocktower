import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { GameView } from '@botc/contracts';
import { SeatCard } from './SeatCard';
import { densityOf, layoutRing, type RingDensity } from './ringLayout';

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
  /** 显示真实角色名：ST 视图与"说书人视野旁观"为 true（纯展示，不带权限）。 */
  showRoles?: boolean;
  canTakeSeat?: (seat: Seat) => boolean;
  onTakeSeat?: (seat: number) => void;
  onSelect?: (seat: number) => void;
  actionsOf?: (seat: Seat) => ReactNode;
}

/**
 * 统一座位环（大厅与房内同一组件）。
 *
 * 半径与座位卡尺寸由「容器内容宽 + 座位数」共同派生（§4.2）：
 * 44 卡在 311 内容宽起可用，< 311 退网格；尺寸不再跟随视口断点。
 * ResizeObserver 只把结果写成 CSS 变量（宽度变化 < 4px 不重算），
 * 座位定位完全交给 CSS 的 --i / --n（§4.3.3），React 不做逐座角度计算。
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
  showRoles,
  canTakeSeat,
  onTakeSeat,
  onSelect,
  actionsOf,
}: Props) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lastWidth = useRef(0);
  const [mode, setMode] = useState<'ring' | 'list'>('ring');
  const [density, setDensity] = useState<RingDensity>('compact');

  const count = seats.length;

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const apply = () => {
      const width = stage.clientWidth;
      if (!width) return;
      if (lastWidth.current !== 0 && Math.abs(width - lastWidth.current) < 4) return;
      lastWidth.current = width;
      const next = layoutRing(width, width, count);
      stage.style.setProperty('--seat-size', `${next.mode === 'ring' ? next.seat : 44}px`);
      stage.style.setProperty('--ring-radius', `${next.mode === 'ring' ? next.radius : 0}px`);
      setMode(next.mode);
      setDensity(next.mode === 'ring' ? densityOf(next.seat) : 'compact');
    };

    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [count]);

  const showRole = showRoles ?? view === 'st';

  return (
    <>
      <div ref={stageRef} className="seat-ring-stage" data-testid="seat-ring-stage">
        <div
          className="seat-ring"
          data-mode={mode}
          data-density={density}
          data-variant={variant}
          data-testid="seat-ring"
          style={{ '--n': count } as CSSProperties}
        >
          {mode === 'ring' ? (
            <div className="seat-ring-center" aria-hidden="true">
              <span className="ring-day">第 {day} 天</span>
              <span className="ring-alive">存活 {aliveCount}</span>
              <span className="ring-phase">{phaseLabel}</span>
            </div>
          ) : null}
          {seats.map((seat, index) => (
            <SeatCard
              key={seat.index}
              seat={seat}
              index={index}
              density={density}
              showRole={showRole}
              isSelf={seat.index === meSeat}
              active={seat.index === activeSeat}
              whisper={whisperSeats.has(seat.index)}
              canTakeSeat={canTakeSeat?.(seat)}
              onTakeSeat={onTakeSeat}
              onSelect={onSelect}
              actions={actionsOf?.(seat)}
            />
          ))}
        </div>
      </div>
      {mode === 'list' ? (
        <p className="ring-adjacency">首尾相邻：1 号 ↔ {count} 号（按就座顺序判定）</p>
      ) : null}
    </>
  );
}
