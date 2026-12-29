import { TOKEN_LABEL } from '../../lib/copy';

/** 标记图例：只列实际会出现的标记，且不与关键状态重复。 */
export function MarkLegend() {
  return (
    <section className="panel legend" data-testid="mark-legend">
      <h3>标记图例</h3>
      <ul>
        <li>
          <span className="legend-dead" aria-hidden="true">
            亡
          </span>
          已死亡（灰度 + 文字）
        </li>
        <li>
          <span className="legend-dot dot-nominated" aria-hidden="true" />
          今日已被提名
        </li>
        <li>
          <span className="legend-dot dot-whisper" aria-hidden="true" />
          耳语中
        </li>
        <li>
          <span className="legend-dot dot-offline" aria-hidden="true" />
          离线
        </li>
        {(['protected', 'poisoned', 'drunk', 'mad'] as const).map((kind) => (
          <li key={kind}>
            <span className={`legend-chip token-${kind}`} aria-hidden="true" />
            {TOKEN_LABEL[kind]}
          </li>
        ))}
        <li>
          <span className="legend-ghost" aria-hidden="true">
            灵
          </span>
          亡灵票已用
        </li>
      </ul>
    </section>
  );
}
