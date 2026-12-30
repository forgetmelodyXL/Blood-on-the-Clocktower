import type { SpectatorGameView } from '@botc/contracts';
import { ChatPanel } from '../chat/ChatPanel';
import { SeatRing } from '../grimoire/SeatRing';
import { AppShell } from '../shell/AppShell';
import { RoomBanner, RoomPhaseTrack, RoomTopBar } from './RoomChrome';
import type { RoomBase } from './types';

interface Props extends Omit<RoomBase, 'view'> {
  view: SpectatorGameView;
}

/** 旁观：只读座位环 + 观众频道。 */
export function SpectatorRoom({
  view,
  busy,
  offline,
  liveMessages,
  chrome,
  onSend,
  onExport,
}: Props) {
  const whisperSeats = new Set(view.whispers.flatMap((whisper) => [whisper.a, whisper.b]));
  const stVision = view.room.spectatorVision === 'storyteller';
  return (
    <AppShell
      mode="spectator"
      topbar={<RoomTopBar view={view} chrome={chrome} />}
      phasebar={<RoomPhaseTrack view={view} />}
      banner={<RoomBanner view={view} chrome={chrome} />}
      seats={view.seats}
      left={
        <section className="panel seat-panel" data-testid="spectator-seats">
          <header className="panel-head">
            <h3>座位</h3>
            <span className="panel-meta">{stVision ? '说书人视野旁观（只读）' : '旁观只读'}</span>
          </header>
          {stVision ? (
            <p className="warn-note" data-testid="spectator-st-vision">
              说书人视野：可见全部身份、标记与夜序，但不能执行任何操作。
            </p>
          ) : null}
          <SeatRing
            seats={view.seats}
            view="spectator"
            showRoles={stVision}
            meSeat={null}
            whisperSeats={whisperSeats}
            day={view.day}
            phaseLabel="旁观"
            aliveCount={view.seats.filter((seat) => seat.alive && seat.nickname).length}
          />
          <p className="panel-hint">
            {stVision
              ? '旁观者看不到聊天内容，也不会获得说书人的任何操作权限。'
              : '旁观者看不到真实角色、标记与夜序。'}
          </p>
        </section>
      }
      center={
        <ChatPanel
          gameId={view.gameId}
          view={view}
          liveMessages={liveMessages}
          offline={offline}
          onSend={onSend}
        />
      }
      right={
        <div className="rail-stack">
          <section className="panel">
            <h3>旁观</h3>
            <p className="panel-hint">你可以观看公开信息；如需参与，请用座位号重新入座。</p>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="review-export"
              disabled={busy}
              onClick={() => onExport(false)}
            >
              导出复盘（脱敏）
            </button>
          </section>
        </div>
      }
    />
  );
}
