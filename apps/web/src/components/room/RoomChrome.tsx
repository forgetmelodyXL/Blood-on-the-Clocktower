import type { GameView } from '@botc/contracts';
import { COPY } from '../../lib/copy';
import { ConnectionBanner } from '../shell/ConnectionBanner';
import { PhaseTrack } from '../shell/PhaseTrack';
import { TopBar } from '../shell/TopBar';
import type { Chrome } from './types';

export function RoomTopBar({ view, chrome }: { view: GameView; chrome: Chrome }) {
  return (
    <TopBar
      roomCode={view.roomCode}
      script={view.script}
      phase={view.phase}
      connection={chrome.connection}
      view={view.me.view}
      seat={view.me.seat}
      onOpenSettings={chrome.onOpenSettings}
      onOpenLog={chrome.onOpenLog}
      onLeave={chrome.onLeave}
      onRetry={chrome.onRetry}
    />
  );
}

export function RoomPhaseTrack({ view }: { view: GameView }) {
  const occupied = view.seats.filter((seat) => seat.nickname !== null);
  const alive = occupied.filter((seat) => seat.alive).length;
  return <PhaseTrack phase={view.phase} day={view.day} alive={alive} total={occupied.length} />;
}

export function RoomBanner({ view, chrome }: { view: GameView; chrome: Chrome }) {
  return (
    <>
      <ConnectionBanner
        status={chrome.connection}
        retryCount={chrome.retryCount}
        nextRetryAt={chrome.nextRetryAt}
        onRetry={chrome.onRetry}
      />
      {view.notices.length > 0 ? (
        <ul className="notices" data-testid="notices">
          {view.notices.map((notice) => (
            <li key={notice}>{notice}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function LobbyHint({ view }: { view: GameView }) {
  return (
    <p className="panel-hint">
      {view.room.isTest ? '测试房间：可补机器人凑人数。' : COPY.seatRingHint}
    </p>
  );
}
