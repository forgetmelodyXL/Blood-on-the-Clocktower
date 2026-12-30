import { useState } from 'react';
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
  onSetPassword: (password: string | null) => Promise<{ ok: boolean; code?: string }>;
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
  onSetPassword,
  onLeave,
}: Props) {
  const [password, setPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordNote, setPasswordNote] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const isSt = view.me.view === 'st';
  const ended = view.phase === 'ended';
  const locked = view.phase !== 'lobby';
  const settings = view.settings;
  const seated = view.room.seated;

  const savePassword = async (next: string | null) => {
    setPasswordBusy(true);
    setPasswordNote(null);
    const result = await onSetPassword(next);
    setPasswordBusy(false);
    if (result.ok) {
      setPassword('');
      setPasswordNote(next === null ? '已清除房间口令' : '已设置房间口令');
    } else {
      setPasswordNote('口令未保存，请重试');
    }
  };

  return (
    <>
      <Drawer open={open} title="房间设置" topInset={topInset} onClose={onClose}>
        {ended ? (
          <p className="readonly-note" data-testid="settings-readonly">
            对局已结束：所有设置与操作均为只读。
          </p>
        ) : null}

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

            <label className="field">
              <span>人数上限{locked ? '（开局后锁定）' : ''}</span>
              <select
                data-testid="max-players"
                value={settings.maxPlayers}
                disabled={busy || locked}
                onChange={(event) =>
                  onCommand('game.settings.update', {
                    settings: { ...settings, maxPlayers: Number(event.target.value) },
                  })
                }
              >
                {Array.from({ length: 11 }, (_, i) => i + 5).map((count) => (
                  <option key={count} value={count} disabled={count < seated}>
                    {count} 人{count < seated ? '（低于已入座）' : ''}
                  </option>
                ))}
              </select>
              <p className="panel-hint">
                已就座 {seated} / {settings.maxPlayers}；不能低于已入座人数。
              </p>
            </label>

            <div className="field">
              <span>旁观者视野{locked ? '（开局后锁定）' : ''}</span>
              <div className="segmented">
                {(['player', 'storyteller'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={settings.spectatorVision === value ? 'is-active' : ''}
                    aria-pressed={settings.spectatorVision === value}
                    data-testid={`spectator-vision-${value}`}
                    disabled={busy || locked}
                    onClick={() =>
                      onCommand('game.settings.update', {
                        settings: { ...settings, spectatorVision: value },
                      })
                    }
                  >
                    {value === 'player' ? '玩家视野' : '说书人视野'}
                  </button>
                ))}
              </div>
              <p
                className={`panel-hint ${settings.spectatorVision === 'storyteller' ? 'hint-danger' : ''}`}
              >
                {settings.spectatorVision === 'storyteller'
                  ? '说书人视野旁观＝能看到全部身份与夜间行动，对局中进入会剧透。'
                  : '玩家视野旁观只看到公开信息，与普通玩家相同。'}
              </p>
            </div>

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

            <div className="field">
              <span>房间口令{locked ? '（开局后锁定）' : ''}</span>
              <p className="panel-hint">
                {view.room.hasPassword
                  ? '已设置：玩家加入时需要输入。'
                  : '未设置：任何看到大厅的人都能加入。'}
              </p>
              <input
                type="password"
                autoComplete="off"
                data-testid="room-password-new"
                value={password}
                maxLength={32}
                disabled={busy || locked || passwordBusy}
                placeholder="4–32 位，可纯数字"
                onChange={(event) => setPassword(event.target.value)}
              />
              <div className="row-gap">
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="room-password-set"
                  disabled={busy || locked || passwordBusy || password.trim().length < 4}
                  onClick={() => void savePassword(password.trim())}
                >
                  设置口令
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="room-password-clear"
                  disabled={busy || locked || passwordBusy || !view.room.hasPassword}
                  onClick={() => void savePassword(null)}
                >
                  清除口令
                </button>
              </div>
              {passwordNote ? <p className="panel-hint">{passwordNote}</p> : null}
            </div>

            <p className="panel-hint">投票：全程实时公开，投出后不可撤回。</p>
          </>
        ) : (
          <ul className="settings-summary">
            <li>剧本：{view.script.name}</li>
            <li>
              人数上限：{settings.maxPlayers} 人（已就座 {seated}）
            </li>
            <li>耳语可见性：{settings.whisperVisibility === 'public' ? '公开' : '隐藏'}</li>
            <li>
              旁观者视野：{settings.spectatorVision === 'storyteller' ? '说书人视野' : '玩家视野'}
            </li>
            <li>夜间公共频道：{settings.publicChatLockedAtNight ? '锁定' : '可发言'}</li>
            <li>玩家耳语：{settings.playerWhisperEnabled ? '开启' : '关闭'}</li>
            <li>房间口令：{view.room.hasPassword ? '已设置' : '未设置'}</li>
          </ul>
        )}

        <div className="divider" />
        {isSt && !ended ? (
          <button
            type="button"
            className="btn btn-danger"
            data-testid="end-game"
            onClick={() => setConfirmEnd(true)}
          >
            结束对局
          </button>
        ) : null}
        <p className="panel-hint">断线后座位与身份保留 10 分钟；超过后可用房间码重新入座。</p>
        <button type="button" className="btn btn-danger" onClick={onLeave}>
          离开房间
        </button>
      </Drawer>

      {confirmEnd ? (
        <div className="modal-scrim" role="presentation" onClick={() => setConfirmEnd(false)}>
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="end-game-title"
            data-testid="end-game-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 id="end-game-title">确认结束对局？</h3>
            <p className="panel-hint">
              结束后全员进入只读回看，不能继续发言、投票或推进阶段；此操作不可撤销。
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="end-game-cancel"
                onClick={() => setConfirmEnd(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="end-game-confirm"
                disabled={busy}
                onClick={() => {
                  setConfirmEnd(false);
                  onCommand('game.end');
                }}
              >
                结束对局
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
