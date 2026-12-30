import type { GameView } from '@botc/contracts';
import { PHASE_TRACK } from '../../lib/copy';

interface Props {
  phase: GameView['phase'];
  day: number;
  alive: number;
  total: number;
}

/** 阶段条只表达位置，不可点击跳阶段（§6.1）。 */
export function PhaseTrack({ phase, day, alive, total }: Props) {
  const currentIndex = PHASE_TRACK.findIndex((item) => item.phase === phase);
  return (
    <div className="phasebar" data-testid="phase-track">
      <ol className="phase-track">
        {PHASE_TRACK.map((item, index) => {
          const state =
            currentIndex < 0
              ? 'idle'
              : index < currentIndex
                ? 'done'
                : index === currentIndex
                  ? 'current'
                  : 'todo';
          return (
            <li
              key={item.phase}
              className={`phase-step is-${state}`}
              aria-current={state === 'current'}
            >
              <span className="phase-step-dot" aria-hidden="true" />
              {item.label}
            </li>
          );
        })}
      </ol>
      <span className="phasebar-meta is-optional">
        第 {day} 天 · 存活 {alive}/{total}
      </span>
    </div>
  );
}
