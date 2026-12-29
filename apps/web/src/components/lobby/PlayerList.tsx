import type { GameView } from '@botc/contracts';
import { initialOf } from '../../lib/format';
import { EmptyState } from '../ui/EmptyState';

interface Props {
  seats: GameView['seats'];
  meSeat: number | null;
  showOnline?: boolean;
}

export function PlayerList({ seats, meSeat, showOnline = true }: Props) {
  const occupied = seats.filter((seat) => seat.nickname !== null);
  return (
    <section className="panel player-list" data-testid="player-list">
      <header className="panel-head">
        <h3>玩家</h3>
        <span className="panel-meta">{occupied.length} 人就座</span>
      </header>
      <p className="player-list-st">说书人 · 房主</p>
      {occupied.length === 0 ? (
        <EmptyState title="还没有玩家就座" hint="把房间码发给朋友，或点空位邀请机器人。" />
      ) : (
        <ul>
          {occupied.map((seat) => (
            <li key={seat.index} className={seat.index === meSeat ? 'is-self' : ''}>
              <span className="list-avatar" aria-hidden="true">
                {initialOf(seat.nickname)}
              </span>
              <span className="list-name">
                {seat.index} 号 {seat.nickname}
                {seat.index === meSeat ? ' · 我' : ''}
              </span>
              {!seat.alive ? <span className="list-dead">已死亡</span> : null}
              {showOnline ? (
                <span
                  className={`presence ${seat.connected ? 'is-online' : 'is-offline'}`}
                  title={seat.connected ? '在线' : '离线'}
                >
                  {seat.connected ? '在线' : '离线'}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
