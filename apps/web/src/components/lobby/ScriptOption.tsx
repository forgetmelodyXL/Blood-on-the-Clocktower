import type * as api from '../../api';
import { Badge } from '../ui/Badge';
import { ScriptImage } from './ScriptImage';

interface Props {
  script: api.ScriptSummary;
  selected: boolean;
  hosts?: string[];
  allowShare: boolean;
  busy: boolean;
  onSelect: () => void;
  onShare: () => void;
}

export function ScriptOption({
  script,
  selected,
  hosts,
  allowShare,
  busy,
  onSelect,
  onShare,
}: Props) {
  return (
    <li className={`script-option ${selected ? 'is-active' : ''}`}>
      <label className="script-row">
        <input
          type="radio"
          name="script"
          data-testid={`script-${script.id}`}
          checked={selected}
          onChange={onSelect}
        />
        <ScriptImage src={script.logoUrl} name={script.name} hosts={hosts} size="sm" />
        <span className="script-name">{script.name}</span>
        <Badge tone={script.source === 'builtin' ? 'neutral' : 'accent'}>
          {script.source === 'builtin' ? '内置' : '自定义'}
        </Badge>
        {script.visibility === 'shared' ? <Badge tone="info">共享</Badge> : null}
        {script.isCustom && script.compositionSource === 'derived' ? (
          <Badge tone="warning" title="配比由服务端按官方公式推算">
            配比推算
          </Badge>
        ) : null}
        <span className="script-meta">
          {script.roleCount} 角色
          {script.version > 1 ? ` · v${script.version}` : ''}
        </span>
        {script.owned && script.isCustom && allowShare ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid={`script-share-${script.id}`}
            disabled={busy}
            onClick={(event) => {
              event.preventDefault();
              onShare();
            }}
          >
            {script.visibility === 'shared' ? '收回' : '共享'}
          </button>
        ) : null}
      </label>
    </li>
  );
}
