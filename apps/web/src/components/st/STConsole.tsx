import type { CommandType, StGameView, StSeatView } from '@botc/contracts';
import { COPY, TEAM_LABEL, TOKEN_LABEL } from '../../lib/copy';
import { Badge } from '../ui/Badge';
import { AnnounceComposer } from './AnnounceComposer';
import { StepCard } from './StepCard';
import { Timer } from './Timer';
import { TokenChip } from '../grimoire/TokenChip';

interface Props {
  view: StGameView;
  busy: boolean;
  offline: boolean;
  offset: number;
  selectedSeat: StSeatView | null;
  onCloseSeat: () => void;
  onCommand: (type: string, payload?: unknown) => void;
  onSendChat: (channel: string, text: string) => void;
  onExport: (reveal: boolean) => void;
}

const PHASE_ACTION: Partial<Record<StGameView['phase'], string>> = {
  lobby: COPY.startDeal,
  dawn: '进入白天讨论',
  day: '开始提名',
  nomination: '无人提名 · 进入处决',
  voting: '宣布投票结果',
  execution: '进入夜晚',
};

const TOKEN_KINDS = ['poisoned', 'drunk', 'mad', 'protected'] as const;

/**
 * 当前阶段的唯一主操作：右栏与 T1 底部操作条共用同一判定，
 * 避免"窄屏底部条和右栏说法不一致"。
 */
export function primaryActionOf(
  view: StGameView,
): { testId: string; label: string; command: CommandType } | null {
  if (view.phase === 'lobby')
    return { testId: 'deal', label: COPY.startDeal, command: 'game.deal' };
  if (view.phase === 'voting') {
    return { testId: 'resolve', label: '宣布投票结果', command: 'vote.resolve' };
  }
  if (view.phase === 'ended') return null;
  if (view.phase === 'night') {
    const pending = view.nightQueue.some((item) => item.status === 'pending');
    return {
      testId: 'advance',
      label: pending ? '完成当前步骤' : '进入黎明',
      command: 'phase.advance',
    };
  }
  const label = PHASE_ACTION[view.phase];
  return label ? { testId: 'advance', label, command: 'phase.advance' } : null;
}

/** 说书人控制台：当前步骤 / 阶段控制 / 计时 / 消息 / 座位详情。 */
export function STConsole({
  view,
  busy,
  offline,
  offset,
  selectedSeat,
  onCloseSeat,
  onCommand,
  onSendChat,
  onExport,
}: Props) {
  const step = view.nightQueue.find((item) => item.status === 'pending') ?? null;
  const roleName = step
    ? (
        view.seats.find((seat) => 'trueRole' in seat && seat.trueRole?.id === step.roleId) as
          StSeatView | undefined
      )?.trueRole?.nameZh
    : null;
  const actionLabel =
    view.phase === 'night'
      ? step
        ? '完成当前步骤'
        : '进入黎明'
      : (PHASE_ACTION[view.phase] ?? null);

  return (
    <div className="st-console" data-testid="st-console">
      {step ? (
        <StepCard
          step={step}
          roleName={roleName ?? step.roleId}
          busy={busy}
          offline={offline}
          onNext={(note) => onCommand('night.next', note ? { note } : {})}
          onSkip={() => onCommand('night.next', {})}
        />
      ) : null}

      <section className="panel st-card">
        <header className="panel-head">
          <h3>阶段控制</h3>
          <span className="panel-meta">操作只在右栏，避免误触</span>
        </header>
        <div className="stack">
          {view.phase === 'lobby' ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="deal"
              disabled={busy || offline}
              onClick={() => onCommand('game.deal')}
            >
              {COPY.startDeal}
            </button>
          ) : null}

          {view.phase === 'voting' ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="resolve"
              disabled={busy || offline}
              onClick={() => onCommand('vote.resolve')}
            >
              宣布投票结果
            </button>
          ) : null}

          {actionLabel &&
          view.phase !== 'lobby' &&
          view.phase !== 'voting' &&
          view.phase !== 'ended' ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="advance"
              disabled={busy || offline}
              onClick={() => onCommand('phase.advance')}
            >
              {actionLabel}
            </button>
          ) : null}

          {view.phase === 'ended' ? <p className="panel-hint">对局已结束，可导出复盘。</p> : null}

          <div className="row-gap">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="review-export"
              disabled={busy}
              onClick={() => onExport(false)}
            >
              导出复盘（脱敏）
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="review-export-reveal"
              disabled={busy}
              onClick={() => onExport(true)}
            >
              导出完整记录（仅说书人）
            </button>
          </div>
        </div>
      </section>

      <Timer
        timer={view.timer}
        offset={offset}
        busy={busy}
        offline={offline}
        onStart={(seconds) => onCommand('timer.set', { kind: 'discussion', seconds })}
        onClear={() => onCommand('timer.clear')}
      />

      <AnnounceComposer busy={busy} offline={offline} onSend={onSendChat} />

      {view.whispers.length > 0 ? (
        <section className="panel st-card" data-testid="st-whispers">
          <header className="panel-head">
            <h3>进行中的私聊</h3>
            <span className="panel-meta">{view.whispers.length} 路</span>
          </header>
          <div className="stack">
            {view.whispers.map((whisper) => (
              <div key={whisper.id} className="row-gap" data-testid="st-whisper-row">
                <span className="whisper-active">
                  {whisper.a} 号 ↔ {whisper.b} 号
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid={`st-whisper-end-${whisper.a}-${whisper.b}`}
                  disabled={busy || offline}
                  onClick={() => onCommand('whisper.end', { whisperId: whisper.id })}
                >
                  结束
                </button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {selectedSeat ? (
        <section className="panel st-card" data-testid="seat-detail">
          <header className="panel-head">
            <h3>{selectedSeat.index} 号详情</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onCloseSeat}>
              关闭
            </button>
          </header>
          <p className="seat-detail-name">{selectedSeat.nickname ?? '空座'}</p>
          <p className="panel-hint">
            真实角色：{selectedSeat.trueRole?.nameZh ?? '未发牌'} · 所见角色：
            {selectedSeat.shownRole?.nameZh ?? '未发牌'} · 阵营：
            {selectedSeat.alignment === 'evil' ? '邪恶' : '善良'}
            {selectedSeat.trueRole
              ? ` · ${TEAM_LABEL[selectedSeat.trueRole.team] ?? selectedSeat.trueRole.team}`
              : ''}
          </p>
          <div className="token-row">
            {selectedSeat.tokens.map((token, index) => (
              <TokenChip key={`${token.kind}-${index}`} token={token} />
            ))}
          </div>
          <div className="row-gap">
            {TOKEN_KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid={`token-add-${kind}`}
                disabled={busy || offline}
                onClick={() =>
                  onCommand('st.token.add', {
                    seat: selectedSeat.index,
                    token: { kind, expiresAt: 'dawn' },
                  })
                }
              >
                + {TOKEN_LABEL[kind]}
              </button>
            ))}
          </div>
          <p className="panel-hint">单播私聊：在「通讯」tab 选择该座位的私聊频道。</p>
          <Badge tone={selectedSeat.alive ? 'success' : 'dead'}>
            {selectedSeat.alive ? '存活' : '已死亡'}
          </Badge>
        </section>
      ) : null}
    </div>
  );
}
