import { useState } from 'react';
import type { GameView } from '@botc/contracts';
import { PHASE_LABEL } from '../../lib/copy';
import { Badge } from '../ui/Badge';

export type ConnectionStatus = 'online' | 'reconnecting' | 'offline';

interface Props {
  roomCode: string | null;
  script: GameView['script'] | null;
  phase: GameView['phase'];
  connection: ConnectionStatus;
  view: GameView['me']['view'] | null;
  seat: number | null;
  /** 旁观者视野（§2.5.2）：说书人视野旁观在顶栏常驻警示徽标。 */
  spectatorVision?: 'player' | 'storyteller';
  onOpenSettings?: () => void;
  /** 只读回看页入口（§2.18 / 设计 §16.1）：跨阶段常驻，窄屏只留图标。 */
  onOpenLog?: () => void;
  onLeave?: () => void;
  onRetry?: () => void;
}

const CONNECTION_LABEL: Record<ConnectionStatus, string> = {
  online: '已连接',
  reconnecting: '重连中',
  offline: '已断线',
};

export function TopBar({
  roomCode,
  script,
  phase,
  connection,
  seat,
  view,
  spectatorVision,
  onOpenSettings,
  onOpenLog,
  onLeave,
  onRetry,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const close = () => setMenuOpen(false);

  return (
    <header className="topbar">
      <div className="brand is-optional">
        <span className="brand-mark">染</span>
        <span className="brand-name">钟楼谜团</span>
      </div>

      <div className="topbar-meta">
        {roomCode ? (
          <span className="topbar-room">
            房间码 <strong data-testid="room-code">{roomCode}</strong>
          </span>
        ) : null}
        {script ? (
          <span className="topbar-script is-optional">
            <strong className="script-name" data-testid="script-name">
              {script.name}
            </strong>
            {script.isCustom ? (
              <Badge tone="accent" testId="custom-script">
                自定义
              </Badge>
            ) : null}
            {script.isCustom && script.compositionSource === 'derived' ? (
              <Badge tone="info" testId="composition-derived">
                配比由系统推算
              </Badge>
            ) : null}
          </span>
        ) : null}
        <Badge tone="accent" testId="phase">
          {PHASE_LABEL[phase]}
        </Badge>
        {view === 'spectator' && spectatorVision === 'storyteller' ? (
          <Badge tone="warning" testId="st-vision-badge">
            说书人视野旁观
          </Badge>
        ) : null}
        <button
          type="button"
          className={`connection connection-${connection} is-optional`}
          data-testid="connection"
          onClick={connection === 'online' ? undefined : onRetry}
          title={connection === 'online' ? '实时连接正常' : '点击立即重试'}
        >
          <span className="dot" aria-hidden="true" />
          {CONNECTION_LABEL[connection]}
        </button>
      </div>

      <div className="topbar-actions is-optional">
        {onOpenSettings ? (
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="open-settings"
            onClick={onOpenSettings}
          >
            设置
          </button>
        ) : null}
        {onLeave ? (
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="leave-room"
            onClick={onLeave}
          >
            离开
          </button>
        ) : null}
      </div>

      {onOpenLog ? (
        <button
          type="button"
          className="btn btn-ghost topbar-log"
          data-testid="open-log"
          aria-label="对局日志"
          title="对局日志"
          onClick={onOpenLog}
        >
          <span aria-hidden="true">▤</span>
          <span className="topbar-log-text">日志</span>
        </button>
      ) : null}

      <button
        type="button"
        className="btn btn-ghost topbar-menu-btn"
        data-testid="topbar-menu"
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
      >
        菜单
      </button>
      {menuOpen ? (
        <div className="topbar-menu" data-testid="topbar-menu-panel" role="menu">
          <p className="topbar-menu-meta">
            {CONNECTION_LABEL[connection]}
            {seat !== null ? ` · ${seat} 号` : ''}
          </p>
          {connection !== 'online' && onRetry ? (
            <button type="button" className="btn btn-ghost" role="menuitem" onClick={onRetry}>
              立即重连
            </button>
          ) : null}
          {onOpenLog ? (
            <button
              type="button"
              className="btn btn-ghost"
              role="menuitem"
              onClick={() => {
                close();
                onOpenLog();
              }}
            >
              对局日志
            </button>
          ) : null}
          {onOpenSettings ? (
            <button
              type="button"
              className="btn btn-ghost"
              role="menuitem"
              onClick={() => {
                close();
                onOpenSettings();
              }}
            >
              房间设置
            </button>
          ) : null}
          {onLeave ? (
            <button
              type="button"
              className="btn btn-ghost"
              role="menuitem"
              onClick={() => {
                close();
                onLeave();
              }}
            >
              离开房间
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
