import type { ChatMessage, CommandType, GameView } from '@botc/contracts';
import type { ConnectionStatus } from '../shell/TopBar';

export interface Chrome {
  connection: ConnectionStatus;
  retryCount: number;
  nextRetryAt: number | null;
  offset: number;
  onRetry: () => void;
  onLeave: () => void;
  onOpenSettings: () => void;
  /** 顶栏"日志"入口：跨阶段常驻，进入只读回看页（§2.18）。 */
  onOpenLog: () => void;
}

export interface RoomBase {
  view: GameView;
  busy: boolean;
  offline: boolean;
  liveMessages: ChatMessage[];
  chrome: Chrome;
  onCommand: (type: CommandType, payload?: unknown) => void;
  onSend: (channel: string, text: string) => Promise<{ ok: boolean; code?: string }>;
  onExport: (reveal: boolean) => void;
}
