import { useEffect, useState } from 'react';
import type {
  ChatMessage,
  CommandType,
  GameView,
  PlayerGameView,
  SpectatorGameView,
  StGameView,
} from '@botc/contracts';
import * as api from '../api';
import { LobbyRoom } from '../components/room/LobbyRoom';
import { PlayerRoom } from '../components/room/PlayerRoom';
import { SpectatorRoom } from '../components/room/SpectatorRoom';
import { StRoom } from '../components/room/StRoom';
import { SettingsDrawer } from '../components/shell/SettingsDrawer';
import type { ConnectionStatus } from '../components/shell/TopBar';

interface Props {
  view: GameView;
  busy: boolean;
  offline: boolean;
  offset: number;
  liveMessages: ChatMessage[];
  connection: ConnectionStatus;
  retryCount: number;
  nextRetryAt: number | null;
  onRetry: () => void;
  onLeave: () => void;
  onCommand: (type: CommandType, payload?: unknown) => void;
  onSend: (channel: string, text: string) => Promise<{ ok: boolean; code?: string }>;
  onExport: (reveal: boolean) => void;
  onSwitchScript: (id: string) => void;
  onSetPassword: (password: string | null) => Promise<{ ok: boolean; code?: string }>;
  onOpenLog: () => void;
}

/** 房内分发：等待厅 / 说书人 / 玩家 / 旁观四套 shell，设置抽屉共用。 */
export function Room({
  view,
  busy,
  offline,
  offset,
  liveMessages,
  connection,
  retryCount,
  nextRetryAt,
  onRetry,
  onLeave,
  onCommand,
  onSend,
  onExport,
  onSwitchScript,
  onSetPassword,
  onOpenLog,
}: Props) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scripts, setScripts] = useState<api.ScriptSummary[]>([]);

  useEffect(() => {
    if (!settingsOpen) return;
    void api.getScripts().then((result) => {
      if (result.ok) setScripts(result.scripts);
    });
  }, [settingsOpen]);

  const chrome = {
    connection,
    retryCount,
    nextRetryAt,
    offset,
    onRetry,
    onLeave,
    onOpenSettings: () => setSettingsOpen(true),
    onOpenLog,
  };
  const shared = { busy, offline, liveMessages, chrome, onCommand, onSend, onExport };

  const room =
    view.phase === 'lobby' ? (
      <LobbyRoom view={view} {...shared} />
    ) : view.me.view === 'st' ? (
      <StRoom view={view as StGameView} {...shared} />
    ) : view.me.view === 'player' ? (
      <PlayerRoom view={view as PlayerGameView} {...shared} />
    ) : (
      <SpectatorRoom view={view as SpectatorGameView} {...shared} />
    );

  return (
    <>
      {room}
      <SettingsDrawer
        open={settingsOpen}
        view={view}
        scripts={scripts}
        busy={busy}
        topInset={connection !== 'online'}
        onClose={() => setSettingsOpen(false)}
        onCommand={onCommand}
        onSwitchScript={onSwitchScript}
        onSetPassword={onSetPassword}
        onLeave={onLeave}
      />
    </>
  );
}
