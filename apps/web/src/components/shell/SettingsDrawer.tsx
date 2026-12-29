import type { CommandType, GameView } from '@botc/contracts';
import type * as api from '../../api';
import { Drawer } from '../ui/Drawer';

interface Props {
  open: boolean;
  view: GameView;
  scripts: api.ScriptSummary[];
  busy: boolean;
  topInset: boolean;
  onClose: () => void;
  onCommand: (type: CommandType, payload?: unknown) => void;
  onSwitchScript: (id: string) => void;
  onLeave: () => void;
}

/** 房间设置抽屉：开局后只读；取决于服务端锁定，而不是客户端判断。 */
export function SettingsDrawer({
  open,
  view,
  scripts,
  busy,
  topInset,
  onClose,
  onCommand,
  onSwitchScript,
  onLeave,
}: Props) {
  const isSt = view.me.view === 'st';
  const locked = view.phase !== 'lobby';
  const settings = view.settings;

  return (
    <Drawer open={open} title="房间设置" topInset={topInset} onClose={onClose}>
      {isSt ? (
        <>
          <label className="field">
            <span>剧本{locked ? '（开局后锁定）' : ''}</span>
            <select
              data-testid="script-switch"
              value={view.script.id}
              disabled={busy || locked}
              onChange={(event) => onSwitchScript(event.target.value)}
            >
              {scripts.map((script) => (
                <option key={script.id} value={script.id}>
                  {script.name}
                  {script.source === 'builtin' ? '（内置）' : ''}
                </option>
              ))}
            </select>
          </label>

          <div className="field">
            <span>耳语可见性</span>
            <div className="segmented">
              {(['public', 'hidden'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={settings.whisperVisibility === value ? 'is-active' : ''}
                  aria-pressed={settings.whisperVisibility === value}
                  disabled={busy || locked}
                  onClick={() =>
                    onCommand('game.settings.update', {
                      settings: { ...settings, whisperVisibility: value },
                    })
                  }
                >
                  {value === 'public' ? '公开' : '隐藏'}
                </button>
              ))}
            </div>
            <p className="panel-hint">
              公开：全员可见耳语关系；隐藏：只有参与者与说书人可见，失败文案不再区分原因。
            </p>
          </div>

          <label className="inline">
            <input
              type="checkbox"
              checked={settings.publicChatLockedAtNight}
              disabled={busy || locked}
              onChange={(event) =>
                onCommand('game.settings.update', {
                  settings: { ...settings, publicChatLockedAtNight: event.target.checked },
                })
              }
            />
            夜间锁定公共频道
          </label>
          <label className="inline">
            <input
              type="checkbox"
              checked={settings.playerWhisperEnabled}
              disabled={busy || locked}
              onChange={(event) =>
                onCommand('game.settings.update', {
                  settings: { ...settings, playerWhisperEnabled: event.target.checked },
                })
              }
            />
            允许玩家发起耳语
          </label>
        </>
      ) : (
        <ul className="settings-summary">
          <li>剧本：{view.script.name}</li>
          <li>耳语可见性：{settings.whisperVisibility === 'public' ? '公开' : '隐藏'}</li>
          <li>夜间公共频道：{settings.publicChatLockedAtNight ? '锁定' : '可发言'}</li>
          <li>玩家耳语：{settings.playerWhisperEnabled ? '开启' : '关闭'}</li>
        </ul>
      )}

      <div className="divider" />
      <p className="panel-hint">断线后座位与身份保留 10 分钟；超过后可用房间码重新入座。</p>
      <button type="button" className="btn btn-danger" onClick={onLeave}>
        离开房间
      </button>
    </Drawer>
  );
}
