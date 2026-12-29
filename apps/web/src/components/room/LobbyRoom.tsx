import { useEffect, useState } from 'react';
import type { GameView } from '@botc/contracts';
import * as api from '../../api';
import { COPY } from '../../lib/copy';
import { ChatPanel } from '../chat/ChatPanel';
import { AppShell } from '../shell/AppShell';
import { SeatRing } from '../grimoire/SeatRing';
import { PlayerList } from '../lobby/PlayerList';
import { ScriptCard } from '../lobby/ScriptCard';
import { LobbyHint, RoomBanner, RoomTopBar } from './RoomChrome';
import type { RoomBase } from './types';

/** 等待厅：左公聊 / 中环形座位 / 右玩家、剧本与开局操作。 */
export function LobbyRoom({
  view,
  busy,
  offline,
  liveMessages,
  chrome,
  onCommand,
  onSend,
}: RoomBase) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [scriptVersion, setScriptVersion] = useState<number | null>(null);
  const isSt = view.me.view === 'st';
  const occupied = view.seats.filter((seat) => seat.nickname !== null).length;
  const meSeat = view.me.seat;
  const whisperSeats = new Set(view.whispers.flatMap((whisper) => [whisper.a, whisper.b]));
  const canTake = (seat: GameView['seats'][number]) =>
    view.me.view !== 'st' && meSeat === null && seat.nickname === null;

  useEffect(() => {
    if (!isSt) return;
    void api.getScripts().then((result) => {
      if (!result.ok) return;
      const script = result.scripts.find((item) => item.id === view.script.id);
      setScriptVersion(script?.version ?? null);
    });
  }, [isSt, view.script.id]);

  const minPlayers = view.room.isTest ? 2 : 5;
  const missing = Math.max(0, minPlayers - occupied);
  const dealDisabled = busy || offline || missing > 0;

  const copyInvite = () => {
    const link = `${location.origin}/?room=${view.roomCode}`;
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    });
  };

  const seatActions = (seat: GameView['seats'][number]) => {
    if (!isSt || !view.room.isTest) return null;
    if (seat.isBot) {
      return (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid={`bot-remove-${seat.index}`}
          disabled={busy || offline}
          onClick={(event) => {
            event.stopPropagation();
            onCommand('test.bot.remove', { seat: seat.index });
          }}
        >
          撤机器人
        </button>
      );
    }
    return (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        data-testid={`bot-add-${seat.index}`}
        disabled={busy || offline || seat.nickname !== null}
        onClick={(event) => {
          event.stopPropagation();
          onCommand('test.bot.add', { seat: seat.index });
        }}
      >
        补机器人
      </button>
    );
  };

  return (
    <>
      <AppShell
        mode="lobby"
        topbar={<RoomTopBar view={view} chrome={chrome} />}
        banner={<RoomBanner view={view} chrome={chrome} />}
        left={
          <ChatPanel
            gameId={view.gameId}
            view={view}
            liveMessages={liveMessages}
            offline={offline}
            onSend={onSend}
          />
        }
        center={
          <section className="panel seat-panel" data-testid="lobby-seats">
            <header className="panel-head">
              <h3>
                座位 {occupied}/{view.seats.length}
              </h3>
              <div className="row-gap">
                <button type="button" className="btn btn-ghost btn-sm" onClick={copyInvite}>
                  {copied ? '已复制邀请链接' : '复制邀请'}
                </button>
              </div>
            </header>
            <SeatRing
              seats={view.seats}
              view={view.me.view}
              meSeat={meSeat}
              whisperSeats={whisperSeats}
              day={view.day}
              phaseLabel="等待厅"
              aliveCount={occupied}
              variant="wide"
              canTakeSeat={canTake}
              onTakeSeat={(seat) => onCommand('seat.take', { seat })}
              actionsOf={seatActions}
            />
            <LobbyHint view={view} />
          </section>
        }
        right={
          <div className="rail-stack">
            <PlayerList seats={view.seats} meSeat={meSeat} />
            <ScriptCard script={view.script} />
            {isSt ? (
              <section className="panel st-card" data-testid="lobby-controls">
                <header className="panel-head">
                  <h3>开局</h3>
                  <span className="panel-meta">
                    {view.room.isTest ? '测试房间 2 人起' : `至少 ${minPlayers} 人`}
                  </span>
                </header>
                <p className="panel-hint">
                  耳语可见性：{view.settings.whisperVisibility === 'public' ? '公开' : '隐藏'} ·
                  夜间公共频道
                  {view.settings.publicChatLockedAtNight ? '锁定' : '开放'}
                </p>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={chrome.onOpenSettings}
                >
                  修改设置
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="deal"
                  disabled={dealDisabled}
                  title={missing > 0 ? `还需 ${missing} 名玩家` : undefined}
                  onClick={() => setConfirming(true)}
                >
                  {COPY.startDeal}
                </button>
                <p className="panel-hint" data-testid="deal-hint">
                  {missing > 0
                    ? `还需 ${missing} 名玩家才能发牌。`
                    : view.room.isTest
                      ? '测试房间已满足最低人数。'
                      : '人数已满足，可以发牌。'}
                </p>
                {view.room.isTest ? null : (
                  <p className="panel-hint" data-testid="bot-hint">
                    正式房间不能补机器人：建房时勾选「测试房间」，并确认服务端
                    ENABLE_TEST_BOTS=true。
                  </p>
                )}
                <p className="panel-hint">发牌后剧本与设置锁定，玩家按座位就座。</p>
              </section>
            ) : (
              <section className="panel">
                <h3>等待说书人</h3>
                <p className="panel-hint">
                  {meSeat === null ? '先点一个空位就座。' : `你已就座 ${meSeat} 号，等待发牌。`}
                </p>
              </section>
            )}
          </div>
        }
      />
      {confirming ? (
        <div className="modal-scrim" role="presentation" onClick={() => setConfirming(false)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="deal-confirm-title"
            data-testid="deal-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="deal-confirm-title">确认发牌？</h3>
            <ul className="deal-summary">
              <li>
                剧本：{view.script.name}
                {scriptVersion !== null ? ` · v${scriptVersion}` : ''} · {view.script.roleCount}{' '}
                角色
              </li>
              <li>
                座位上限：{view.seats.length} 人（当前 {occupied} 人）
              </li>
              <li>耳语可见性：{view.settings.whisperVisibility === 'public' ? '公开' : '隐藏'}</li>
              <li>投票：全程实时公开，投出后不可撤回</li>
            </ul>
            <p className="panel-hint">发牌后剧本与设置锁定，未就座玩家将无法再入座。</p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="deal-cancel"
                onClick={() => setConfirming(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="deal-confirm"
                disabled={busy || offline}
                onClick={() => {
                  setConfirming(false);
                  onCommand('game.deal');
                }}
              >
                确认发牌
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
