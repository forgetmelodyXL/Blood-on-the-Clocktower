import { useEffect, useState } from 'react';
import type { StGameView } from '@botc/contracts';
import { EmptyState } from '../ui/EmptyState';
import { ChatPanel } from '../chat/ChatPanel';
import { SeatRing } from '../grimoire/SeatRing';
import { MarkLegend } from '../st/MarkLegend';
import { NightQueue } from '../st/NightQueue';
import { primaryActionOf, STConsole } from '../st/STConsole';
import { STStatus } from '../st/STStatus';
import { VotePanel } from '../vote/VotePanel';
import { AppShell } from '../shell/AppShell';
import { RoomBanner, RoomPhaseTrack, RoomTopBar } from './RoomChrome';
import type { RoomBase } from './types';

interface Props extends Omit<RoomBase, 'view'> {
  view: StGameView;
}

type StTab = 'night' | 'vote' | 'chat';

/** 说书人房内：左魔典 / 中夜序·计票·通讯 / 右控制台。 */
export function StRoom({
  view,
  busy,
  offline,
  liveMessages,
  chrome,
  onCommand,
  onSend,
  onExport,
}: Props) {
  const [tab, setTab] = useState<StTab>('night');
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);

  useEffect(() => {
    if (view.phase === 'voting') setTab('vote');
    else if (view.phase === 'night') setTab('night');
  }, [view.phase]);

  const whisperSeats = new Set(view.whispers.flatMap((whisper) => [whisper.a, whisper.b]));
  const detailSeat = view.seats.find((seat) => seat.index === selectedSeat) ?? null;
  const hasVote = Boolean(view.voting) || view.nominations.length > 0;
  const primary = primaryActionOf(view);

  return (
    <AppShell
      mode="st"
      topbar={<RoomTopBar view={view} chrome={chrome} />}
      phasebar={<RoomPhaseTrack view={view} />}
      banner={<RoomBanner view={view} chrome={chrome} />}
      seats={view.seats}
      actions={
        primary ? (
          <button
            type="button"
            className="btn btn-primary"
            data-primary
            data-testid={`bar-${primary.testId}`}
            disabled={busy || offline}
            onClick={() => onCommand(primary.command, {})}
          >
            {primary.label}
          </button>
        ) : (
          <p className="panel-hint">对局已结束，可在抽屉导出复盘。</p>
        )
      }
      left={
        <div className="rail-stack">
          <section className="panel grimoire" data-testid="grimoire">
            <header className="panel-head">
              <h3>魔典</h3>
              <span className="panel-meta">第 {view.day} 天</span>
            </header>
            <SeatRing
              seats={view.seats}
              view="st"
              meSeat={null}
              whisperSeats={whisperSeats}
              day={view.day}
              phaseLabel="说书人"
              aliveCount={view.seats.filter((seat) => seat.alive && seat.nickname).length}
              activeSeat={selectedSeat}
              onSelect={setSelectedSeat}
            />
            <p className="panel-hint">点座位在右栏查看真实角色、标记与私聊入口。</p>
          </section>
          <STStatus view={view} />
          <MarkLegend />
        </div>
      }
      center={
        <div className="workspace">
          <div className="segmented st-tabs" role="tablist" aria-label="说书人工作区">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'night'}
              className={tab === 'night' ? 'is-active' : ''}
              data-testid="st-tab-night"
              onClick={() => setTab('night')}
            >
              夜序
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'vote'}
              className={tab === 'vote' ? 'is-active' : ''}
              data-testid="st-tab-vote"
              onClick={() => setTab('vote')}
            >
              计票
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'chat'}
              className={tab === 'chat' ? 'is-active' : ''}
              data-testid="st-tab-chat"
              onClick={() => setTab('chat')}
            >
              通讯
            </button>
          </div>

          <div className="workspace-body">
            {tab === 'night' ? (
              <NightQueue
                queue={view.nightQueue}
                log={view.nightLog}
                seats={view.seats}
                day={view.day}
              />
            ) : null}
            {tab === 'vote' ? (
              hasVote ? (
                <VotePanel view={view} busy={busy} offline={offline} onVote={() => undefined} />
              ) : (
                <EmptyState
                  title="当前没有进行中的投票"
                  hint="玩家发起提名后，这里会实时显示票型。"
                />
              )
            ) : null}
            {tab === 'chat' ? (
              <ChatPanel
                gameId={view.gameId}
                view={view}
                liveMessages={liveMessages}
                offline={offline}
                onSend={onSend}
              />
            ) : null}
          </div>
        </div>
      }
      right={
        <STConsole
          view={view}
          busy={busy}
          offline={offline}
          offset={chrome.offset}
          selectedSeat={detailSeat}
          onCloseSeat={() => setSelectedSeat(null)}
          onCommand={(type, payload) => onCommand(type as Parameters<typeof onCommand>[0], payload)}
          onSendChat={(channel, text) => void onSend(channel, text)}
          onExport={onExport}
        />
      }
    />
  );
}
