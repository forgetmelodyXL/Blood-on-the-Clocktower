import type { GameView } from '@botc/contracts';
import { Badge } from '../ui/Badge';
import { COPY } from '../../lib/copy';
import { FollowHint } from './FollowHint';
import { VoteMeter } from './VoteMeter';
import { VoteRow, type VoteCell } from './VoteRow';

interface Props {
  view: GameView;
  offline: boolean;
  busy: boolean;
  onVote: (kind: 'for' | 'against') => void;
}

const RESULT_LABEL: Record<
  string,
  { text: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  passed: { text: '通过', tone: 'success' },
  failed: { text: '未通过', tone: 'warning' },
  tied: { text: '平票 · 无人处决', tone: 'warning' },
  pending: { text: '投票中', tone: 'neutral' },
};

/**
 * 实时计票（D25）：票型全程公开，阈值只用服务端 `voting.threshold`；
 * 投票只能投一次，不提供任何撤回入口。
 */
export function VotePanel({ view, offline, busy, onVote }: Props) {
  const voting = view.voting;
  const settled = voting ? null : (view.nominations.at(-1) ?? null);
  if (!voting && !settled) return null;

  const current =
    (voting ? view.nominations.find((item) => item.result === 'pending') : null) ??
    settled ??
    view.nominations.at(-1) ??
    null;
  const votes = voting?.votes ?? settled?.votes ?? [];
  const ghost = votes.filter((vote) => vote.kind === 'ghost').length;
  const against = votes.filter((vote) => vote.kind === 'against').length;
  const forCount = votes.filter((vote) => vote.kind !== 'against').length;
  const threshold = voting?.threshold ?? null;
  const reached = threshold !== null && forCount >= threshold;
  const seated = view.seats.filter((seat) => seat.nickname !== null);
  const eligible = seated.filter((seat) => seat.alive || !seat.ghostVoteUsed).length;
  const pendingSeats = new Set(voting?.pendingSeats ?? []);
  const ineligible = seated.filter((seat) => !seat.alive && seat.ghostVoteUsed).length;
  const myVote = votes.find((vote) => vote.seat === view.me.seat)?.kind ?? null;
  const result = current ? RESULT_LABEL[current.result] : null;
  const canVote = view.me.view === 'player' && Boolean(voting);
  const voteDisabled = busy || offline || !view.me.canAct.vote || myVote !== null;
  const votedFor = myVote === 'for' || myVote === 'ghost';
  const votedAgainst = myVote === 'against';

  const cellOf = (seat: GameView['seats'][number]): VoteCell => {
    const vote = votes.find((item) => item.seat === seat.index);
    if (vote) return vote.kind;
    if (!seat.alive && seat.ghostVoteUsed) return 'ineligible';
    if (voting && pendingSeats.has(seat.index)) return 'none';
    return 'none';
  };

  return (
    <section className="vote-panel" data-testid="nomination">
      <header className="vote-head">
        <h3>投票</h3>
        <Badge tone="info">
          <span className="live-dot" aria-hidden="true" /> 实时公开
        </Badge>
        {current ? (
          <span className="vote-subject">
            {current.nominatorSeat} 号 提名 {current.nomineeSeat} 号
          </span>
        ) : null}
        {result && !voting ? <Badge tone={result.tone}>{result.text}</Badge> : null}
      </header>

      {voting ? (
        <>
          <div className="vote-summary">
            <span className="vote-count">
              <span className="vote-label">票数 </span>
              <span className={`vote-number ${reached ? 'is-reached' : ''}`}>{forCount}</span>
            </span>
            <span className="vote-threshold">
              <Badge tone={reached ? 'success' : 'warning'}>
                {reached ? '已达通过线' : '未达通过线'}
              </Badge>
              <span className="vote-required">需 {threshold} 票</span>
            </span>
          </div>

          <VoteMeter
            forCount={forCount - ghost}
            ghost={ghost}
            against={against}
            pending={voting.pendingSeats.length}
            ineligible={ineligible}
            threshold={threshold ?? 0}
            eligible={eligible}
          />

          <p className="vote-tally" data-testid="vote-tally">
            赞成 {forCount - ghost} · 亡灵 {ghost} · 反对 {against} · 未投{' '}
            {voting.pendingSeats.length}
            {ineligible > 0 ? ` · 不可投 ${ineligible}` : ''}
          </p>

          <ul className="vote-rows">
            {seated.map((seat) => (
              <VoteRow
                key={seat.index}
                seat={seat}
                cell={cellOf(seat)}
                isSelf={seat.index === view.me.seat}
                compact={view.me.view === 'player'}
              />
            ))}
          </ul>

          {view.me.view === 'player' ? (
            <FollowHint myVote={myVote} forCount={forCount} againstCount={against} />
          ) : null}

          {canVote ? (
            <div className="vote-actions">
              <button
                type="button"
                className={`btn ${votedFor ? 'btn-primary' : ''} ${
                  votedAgainst ? 'is-dimmed' : ''
                }`}
                data-testid="vote"
                aria-pressed={votedFor}
                aria-disabled={voteDisabled}
                disabled={voteDisabled}
                onClick={() => onVote('for')}
              >
                {votedFor ? (myVote === 'ghost' ? '已投 亡灵票' : '已投 赞成') : '赞成'}
              </button>
              <button
                type="button"
                className={`btn ${votedAgainst ? 'btn-primary' : ''} ${
                  votedFor ? 'is-dimmed' : ''
                }`}
                data-testid="vote-against"
                aria-pressed={votedAgainst}
                aria-disabled={voteDisabled || !view.me.alive}
                disabled={voteDisabled || !view.me.alive}
                title={
                  !view.me.alive
                    ? '亡灵票只能投赞成'
                    : votedFor
                      ? '已投赞成，本票不可撤回'
                      : undefined
                }
                onClick={() => onVote('against')}
              >
                {votedAgainst ? '已投 反对' : '反对'}
              </button>
            </div>
          ) : null}
          {canVote && !myVote && !view.me.canAct.vote ? (
            <p className="vote-note">
              {view.me.alive ? '当前不能投票（阶段限制或已投）。' : '亡灵票已用，不能再投票。'}
            </p>
          ) : null}
          {offline ? <p className="inline-warning">票数停在最后一次快照，可能已过期。</p> : null}
          {view.me.view === 'st' ? <p className="vote-note">{COPY.stVoteHint}</p> : null}
        </>
      ) : (
        <>
          <ul className="vote-rows">
            {seated.map((seat) => (
              <VoteRow
                key={seat.index}
                seat={seat}
                cell={votes.find((vote) => vote.seat === seat.index)?.kind ?? 'none'}
                isSelf={seat.index === view.me.seat}
                compact
              />
            ))}
          </ul>
          <p className="vote-tally" data-testid="vote-tally">
            票数 {forCount}
          </p>
        </>
      )}
    </section>
  );
}
