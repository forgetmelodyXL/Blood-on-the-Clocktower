import type * as api from '../../api';
import { ImportDropzone } from './ImportDropzone';
import { ScriptImage } from './ScriptImage';
import { ScriptOption } from './ScriptOption';

interface Props {
  scripts: api.ScriptSummary[];
  selectedId: string;
  detail: api.ScriptDetail | null;
  hosts?: string[];
  allowShare: boolean;
  busy: boolean;
  brokenIcons: number;
  importText: string;
  importIssues: api.ScriptIssue[];
  importNote: string | null;
  shareImport: boolean;
  onSelect: (id: string) => void;
  onShare: (script: api.ScriptSummary) => void;
  onImportText: (value: string) => void;
  onImportFile: (file: File | undefined) => void;
  onImportShare: (value: boolean) => void;
  onImport: () => void;
  onIconBroken: () => void;
}

/** 剧本库：内置 + 我的导入，默认私有；导入与共享开关都在这里。 */
export function ScriptLibrary({
  scripts,
  selectedId,
  detail,
  hosts,
  allowShare,
  busy,
  brokenIcons,
  importText,
  importIssues,
  importNote,
  shareImport,
  onSelect,
  onShare,
  onImportText,
  onImportFile,
  onImportShare,
  onImport,
  onIconBroken,
}: Props) {
  return (
    <section className="script-library" data-testid="script-library">
      <div className="scripts-head">
        <strong>剧本</strong>
        <span className="panel-hint">建房时选用；内置与我的导入，默认私有</span>
      </div>
      <ul className="script-list">
        {scripts.map((script) => (
          <ScriptOption
            key={script.id}
            script={script}
            selected={selectedId === script.id}
            hosts={hosts}
            allowShare={allowShare}
            busy={busy}
            onSelect={() => onSelect(script.id)}
            onShare={() => onShare(script)}
          />
        ))}
      </ul>

      <ImportDropzone
        text={importText}
        issues={importIssues}
        note={importNote}
        share={shareImport}
        allowShare={Boolean(allowShare)}
        busy={busy}
        onChange={onImportText}
        onFile={onImportFile}
        onShareChange={onImportShare}
        onImport={onImport}
      />

      {detail && detail.id === selectedId ? (
        <details className="script-roles">
          <summary>
            查看 {detail.name} 的角色（{detail.roles.length}）
          </summary>
          <ul className="role-chips">
            {detail.roles.map((role) => (
              <li key={role.id} title={role.abilityText}>
                <ScriptImage
                  src={role.imageUrl}
                  name={role.nameZh}
                  hosts={hosts}
                  size="sm"
                  onBroken={onIconBroken}
                />
                <span>{role.nameZh}</span>
              </li>
            ))}
          </ul>
          {brokenIcons > 0 ? (
            <p className="panel-hint" data-testid="icon-broken">
              {brokenIcons} 张图标不可用，已显示占位
            </p>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}
