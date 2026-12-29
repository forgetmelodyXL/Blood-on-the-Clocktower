import type { ScriptInfo } from '@botc/contracts';
import { COPY, TEAM_LABEL } from '../../lib/copy';
import { Badge } from '../ui/Badge';

interface Props {
  script: ScriptInfo;
}

/**
 * 剧本卡：配比来源是剧本级单一字段（D26）。
 * 只有 derived 才出现"配比由系统推算"；内置/自带配比表只显示"配比来源：剧本科表"。
 */
export function ScriptCard({ script }: Props) {
  // 内置剧本自带官方配比表：即使当前人数不在表内也不标"系统推算"（P0-4）。
  const derived = script.compositionSource === 'derived' && script.isCustom;
  return (
    <section className="panel script-card" data-testid="script-card">
      <header className="panel-head">
        <h3 className="script-title" data-testid="script-card-name">
          {script.name}
        </h3>
        {script.isCustom ? <Badge tone="accent">自定义</Badge> : <Badge>内置</Badge>}
      </header>
      {script.composition.length > 0 ? (
        <ul className="composition-chips" data-testid="composition-chips">
          {script.composition.map((entry) => (
            <li key={entry.team} className={`composition-chip team-${entry.team}`}>
              <span>{TEAM_LABEL[entry.team] ?? entry.team}</span>
              <strong>{entry.count}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel-hint">当前人数暂无配比行（官方 5–15 人）。</p>
      )}
      <p className="panel-meta">
        {script.roleCount} 个角色 ·{' '}
        <span
          className={derived ? 'source-derived' : 'source-script'}
          data-testid="composition-source"
        >
          {derived ? COPY.derivedNote : COPY.scriptSource}
        </span>
      </p>
      {script.isCustom ? (
        <p className="panel-hint" data-testid="custom-script-note">
          {COPY.customScriptNote}
        </p>
      ) : null}
    </section>
  );
}
