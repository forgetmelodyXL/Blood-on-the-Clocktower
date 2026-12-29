import type { StGameView } from '@botc/contracts';
import { TOKEN_LABEL } from '../../lib/copy';
import { TokenChip } from '../grimoire/TokenChip';

interface Props {
  view: StGameView;
}

const nameOf = (seat: StGameView['seats'][number]) =>
  `${seat.index} 号${seat.nickname ? ` ${seat.nickname}` : ''}`;

/** 说书人左栏关键状态：死亡名单 / 带标记座位 / 耳语对 / 亡灵票。 */
export function STStatus({ view }: Props) {
  const occupied = view.seats.filter((seat) => seat.nickname !== null);
  const dead = occupied.filter((seat) => !seat.alive);
  const marked = occupied.filter((seat) => seat.tokens.length > 0);
  const ghosts = occupied.filter((seat) => !seat.alive && seat.ghostVoteUsed);

  return (
    <section className="panel st-status" data-testid="st-status">
      <header className="panel-head">
        <h3>关键状态</h3>
        <span className="panel-meta">存活 {occupied.length - dead.length}</span>
      </header>
      <dl>
        <div>
          <dt>死亡</dt>
          <dd>{dead.length > 0 ? dead.map(nameOf).join('、') : '无'}</dd>
        </div>
        <div>
          <dt>带标记</dt>
          <dd>
            {marked.length > 0
              ? marked.map((seat) => (
                  <span key={seat.index} className="st-status-tokens">
                    {seat.index} 号
                    {seat.tokens.map((token, index) => (
                      <TokenChip key={`${seat.index}-${token.kind}-${index}`} token={token} />
                    ))}
                  </span>
                ))
              : '无'}
          </dd>
        </div>
        <div>
          <dt>耳语</dt>
          <dd>
            {view.whispers.length > 0
              ? view.whispers.map((whisper) => `${whisper.a} 号 ↔ ${whisper.b} 号`).join('、')
              : '无'}
          </dd>
        </div>
        <div>
          <dt>亡灵票</dt>
          <dd>
            {ghosts.length > 0 ? `${ghosts.map((seat) => seat.index).join('、')} 号已用` : '无'}
          </dd>
        </div>
      </dl>
      <p className="panel-hint">
        标记：{TOKEN_LABEL.protected} / {TOKEN_LABEL.poisoned} / {TOKEN_LABEL.drunk} /{' '}
        {TOKEN_LABEL.mad}
      </p>
    </section>
  );
}
