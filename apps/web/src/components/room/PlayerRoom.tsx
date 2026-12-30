import type { PlayerGameView } from '@botc/contracts';
import { COPY } from '../../lib/copy';
import { ChatPanel } from '../chat/ChatPanel';
import { MyRoleCard } from '../grimoire/MyRoleCard';
import { SeatRing } from '../grimoire/SeatRing';
import { PlayerList } from '../lobby/PlayerList';
import { AppShell } from '../shell/AppShell';
import { NominationCard } from '../vote/NominationCard';
import { VotePanel } from '../vote/VotePanel';
import { WhisperBar, WhisperDock } from '../whisper/WhisperDock';
import { RoomBanner, RoomPhaseTrack, RoomTopBar } from './RoomChrome';
import type { RoomBase } from './types';

interface Props extends Omit<RoomBase, 'view'> {
  view: PlayerGameView;
}

/** 玩家房内：左角色与座位 / 中聊天 / 右当前阶段能做的事。 */
export function PlayerRoom({
  view,
  busy,
  offline,
  liveMessages,
  chrome,
  onCommand,
  onSend,
  onExport,
}: Props) {
  const meSeat = view.me.seat;
  const whisperSeats = new Set(view.whispers.flatMap((whisper) => [whisper.a, whisper.b]));
  const inVote = Boolean(view.voting);
  const canNominate = view.phase === 'day' || view.phase === 'nomination';
  const myVote = view.voting?.votes.find((vote) => vote.seat === meSeat)?.kind ?? null;
  const voteDisabled = busy || offline || !view.me.canAct.vote || myVote !== null;

  return (
    <AppShell
      mode="player"
      topbar={<RoomTopBar view={view} chrome={chrome} />}
      phasebar={<RoomPhaseTrack view={view} />}
      banner={
        <>
          <RoomBanner view={view} chrome={chrome} />
          <WhisperBar
            view={view}
            offset={chrome.offset}
            busy={busy}
            offline={offline}
            onEnd={() =>
              view.me.whisperId
                ? onCommand('whisper.end', { whisperId: view.me.whisperId })
                : undefined
            }
          />
        </>
      }
      seats={view.seats}
      actions={({ openActions }) =>
        inVote ? (
          <>
            <button
              type="button"
              className="btn btn-primary"
              data-primary
              data-testid="bar-vote"
              disabled={voteDisabled}
              onClick={() => onCommand('vote.cast', { kind: 'for' })}
            >
              赞成
            </button>
            <button
              type="button"
              className="btn"
              data-testid="bar-vote-against"
              disabled={voteDisabled || !view.me.alive}
              onClick={() => onCommand('vote.cast', { kind: 'against' })}
            >
              反对
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            data-primary
            data-testid="bar-actions"
            onClick={openActions}
          >
            {canNominate ? '提名 / 投票' : '当前阶段操作'}
          </button>
        )
      }
      left={
        <div className="rail-stack">
          <MyRoleCard me={view.me} />
          <section className="panel seat-panel" data-testid="player-seats">
            <header className="panel-head">
              <h3>座位</h3>
              <span className="panel-meta">{view.seats.length} 座</span>
            </header>
            <SeatRing
              seats={view.seats}
              view="player"
              meSeat={meSeat}
              whisperSeats={whisperSeats}
              day={view.day}
              phaseLabel="玩家"
              aliveCount={view.seats.filter((seat) => seat.alive && seat.nickname).length}
            />
            <p className="panel-hint">{COPY.seatRingHint}</p>
          </section>
          <PlayerList seats={view.seats} meSeat={meSeat} />
        </div>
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
          {inVote ? (
            <VotePanel
              view={view}
              busy={busy}
              offline={offline}
              onVote={(kind) => onCommand('vote.cast', { kind })}
            />
          ) : null}

          {canNominate && !inVote ? (
            <NominationCard
              view={view}
              busy={busy}
              offline={offline}
              onNominate={(seat) => onCommand('nomination.make', { nominee: seat })}
            />
          ) : null}

          {view.phase === 'night' ? (
            <section className="panel" data-testid="night-card">
              <h3>夜深了</h3>
              <p className="panel-hint">{COPY.nightPlayerHint}</p>
            </section>
          ) : null}

          {!inVote &&
          (view.phase === 'execution' || view.phase === 'ended') &&
          view.nominations.length > 0 ? (
            <VotePanel view={view} busy={busy} offline={offline} onVote={() => undefined} />
          ) : null}

          <WhisperDock
            view={view}
            busy={busy}
            offline={offline}
            offset={chrome.offset}
            onCommand={(type, payload) => onCommand(type, payload)}
          />

          <section className="panel" data-testid="my-status">
            <header className="panel-head">
              <h3>我的状态</h3>
              <span className="panel-meta">
                {view.me.seat} 号 · {view.me.alive ? '存活' : '已死亡'}
              </span>
            </header>
            <p className="panel-hint">
              {view.me.ghostVoteUsed ? '亡灵票已用。' : '仍保留一次亡灵票（死亡后可用）。'}
            </p>
            {view.winner ? (
              <p className="winner" data-testid="winner">
                胜负：{view.winner.team === 'good' ? '善良阵营' : '邪恶阵营'} · {view.winner.reason}
              </p>
            ) : null}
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
