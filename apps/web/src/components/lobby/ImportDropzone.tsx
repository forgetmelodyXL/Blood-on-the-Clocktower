import type * as api from '../../api';
import { COPY } from '../../lib/copy';
import { IssueList } from './IssueList';

interface Props {
  text: string;
  issues: api.ScriptIssue[];
  note: string | null;
  share: boolean;
  allowShare: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onFile: (file: File | undefined) => void;
  onShareChange: (value: boolean) => void;
  onImport: () => void;
}

/** 导入官方格式 JSON：拖拽/选择/粘贴；错误一次列全，有错误则禁用导入。 */
export function ImportDropzone({
  text,
  issues,
  note,
  share,
  allowShare,
  busy,
  onChange,
  onFile,
  onShareChange,
  onImport,
}: Props) {
  const errors = issues.filter((issue) => issue.level === 'error').length;
  return (
    <details className="import">
      <summary>导入剧本 JSON（官方格式）</summary>
      <p className="panel-hint">{COPY.importHint}</p>
      <textarea
        data-testid="import-json"
        value={text}
        rows={5}
        onChange={(event) => onChange(event.target.value)}
        placeholder='粘贴 [{"_meta":{...}},{"id":"..."}]'
      />
      <input
        type="file"
        data-testid="import-file"
        accept=".json,application/json"
        onChange={(event) => onFile(event.target.files?.[0])}
      />
      {allowShare ? (
        <label className="inline">
          <input
            type="checkbox"
            data-testid="import-share"
            checked={share}
            onChange={(event) => onShareChange(event.target.checked)}
          />
          导入后共享给所有人
        </label>
      ) : null}
      <button
        type="button"
        className="btn btn-primary btn-sm"
        data-testid="import-script"
        disabled={busy || errors > 0}
        onClick={onImport}
      >
        导入到我的剧本库
      </button>
      {errors > 0 ? <p className="inline-error">修正 {errors} 个错误后可导入</p> : null}
      {note ? (
        <p className="inline-success" data-testid="import-note">
          {note}
        </p>
      ) : null}
      <IssueList issues={issues} />
    </details>
  );
}
