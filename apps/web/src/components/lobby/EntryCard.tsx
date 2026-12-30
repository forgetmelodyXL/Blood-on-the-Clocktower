import { useState } from 'react';
import type * as api from '../../api';
import { COPY } from '../../lib/copy';
import { AccountPanel } from '../auth/AccountPanel';
import { Badge } from '../ui/Badge';
import { CreateWizard } from './CreateWizard';
import { ScriptLibrary } from './ScriptLibrary';

interface Props {
  me: api.AuthUser | null;
  config: api.AppConfig | null;
  nickname: string;
  roomInput: string;
  testRoom: boolean;
  error: string | null;
  busy: boolean;
  scripts: api.ScriptSummary[];
  selectedScriptId: string;
  scriptDetail: api.ScriptDetail | null;
  importText: string;
  importIssues: api.ScriptIssue[];
  importNote: string | null;
  shareImport: boolean;
  brokenIcons: number;
  onNickname: (value: string) => void;
  onRoomInput: (value: string) => void;
  onTestRoom: (value: boolean) => void;
  onNavigate: (path: string) => void;
  onSelectScript: (id: string) => void;
  onShareScript: (script: api.ScriptSummary) => void;
  onImportText: (value: string) => void;
  onImportFile: (file: File | undefined) => void;
  onImportShare: (value: boolean) => void;
  onImport: () => void;
  onIconBroken: () => void;
  onCreate: () => void;
  onWizardCreate: (whisperVisibility: 'public' | 'hidden') => void;
  onJoin: () => void;
}

/** 入口页：访客优先，登录是可选增强；建房/加入主路径不挡。 */
export function EntryCard(props: Props) {
  const { me, config, busy, error } = props;
  const [wizard, setWizard] = useState(false);
  return (
    <main className="entry">
      <header className="entry-hero">
        <p className="entry-eyebrow">BLOOD ON THE CLOCKTOWER</p>
        <h1>染·钟楼谜团</h1>
        <p className="entry-tagline">
          建房、就座、发牌、夜晚推进、提名投票。纯文字，专注讨论与推理。
        </p>
        <div className="entry-pills">
          <Badge tone="accent">说书人操作台</Badge>
          <Badge tone="info">玩家通讯优先</Badge>
          <Badge tone="neutral">5–15 人</Badge>
        </div>
        <div className="row-gap">
          <button
            type="button"
            className="btn"
            data-testid="open-hall"
            onClick={() => props.onNavigate('/hall')}
          >
            浏览游戏大厅
          </button>
        </div>
      </header>

      <div className="entry-grid">
        <section className="panel entry-main">
          <label className="field">
            <span>昵称</span>
            <input
              data-testid="nickname"
              value={props.nickname}
              maxLength={16}
              onChange={(event) => props.onNickname(event.target.value)}
              placeholder="你的昵称"
            />
          </label>

          <label className="inline">
            <input
              type="checkbox"
              data-testid="test-room"
              checked={props.testRoom}
              disabled={!config?.testBots}
              onChange={(event) => props.onTestRoom(event.target.checked)}
            />
            测试房间（可补机器人）
          </label>
          {config && !config.testBots ? (
            <p className="panel-hint" data-testid="test-room-hint">
              服务端未开启测试机器人（需 ENABLE_TEST_BOTS=true），此项不可勾选。
            </p>
          ) : null}
          {!config ? (
            <p className="panel-hint" data-testid="test-room-hint">
              正在读取服务端配置…
            </p>
          ) : null}

          <div className="row-gap">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="create-room"
              disabled={busy || me?.kind !== 'account'}
              onClick={() => props.onCreate()}
            >
              {COPY.createRoom}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="open-wizard"
              disabled={busy || me?.kind !== 'account'}
              onClick={() => setWizard(true)}
            >
              建房向导
            </button>
          </div>
          {me?.kind !== 'account' ? (
            <p className="panel-hint" data-testid="create-hint">
              {COPY.authRequired}
            </p>
          ) : null}

          {me?.kind === 'account' ? (
            <ScriptLibrary
              scripts={props.scripts}
              selectedId={props.selectedScriptId}
              detail={props.scriptDetail}
              hosts={config?.imageHosts}
              allowShare={Boolean(config?.allowGlobalScripts)}
              busy={busy}
              brokenIcons={props.brokenIcons}
              importText={props.importText}
              importIssues={props.importIssues}
              importNote={props.importNote}
              shareImport={props.shareImport}
              onSelect={props.onSelectScript}
              onShare={props.onShareScript}
              onImportText={props.onImportText}
              onImportFile={props.onImportFile}
              onImportShare={props.onImportShare}
              onImport={props.onImport}
              onIconBroken={props.onIconBroken}
            />
          ) : null}

          <div className="divider" />

          <label className="field">
            <span>房间码</span>
            <input
              data-testid="room-code-input"
              value={props.roomInput}
              maxLength={6}
              onChange={(event) => props.onRoomInput(event.target.value.toUpperCase())}
              placeholder="6 位房间码"
            />
          </label>
          <button
            type="button"
            className="btn"
            data-testid="join-room"
            disabled={busy}
            onClick={props.onJoin}
          >
            {COPY.joinRoom}
          </button>
          {error ? (
            <p className="inline-error" data-testid="entry-error">
              {error}
            </p>
          ) : null}
        </section>

        <div className="entry-side">
          <AccountPanel
            me={me}
            next={props.roomInput ? `/?room=${props.roomInput}` : '/'}
            onNavigate={props.onNavigate}
          />
          <section className="panel entry-help">
            <h3>怎么开始</h3>
            <ol>
              <li>说书人登录后创建房间，选内置或导入剧本。</li>
              <li>玩家用房间码加入，点空位就座。</li>
              <li>发牌后进入夜晚，一切操作在右栏。</li>
            </ol>
            <p className="panel-hint">访客可直接加入并打完一整局；建房需要账号。</p>
          </section>
        </div>
      </div>

      <CreateWizard
        open={wizard}
        nickname={props.nickname}
        scripts={props.scripts}
        selectedId={props.selectedScriptId}
        allowTest={Boolean(props.config?.testBots)}
        testRoom={props.testRoom}
        busy={busy}
        onClose={() => setWizard(false)}
        onSelectScript={props.onSelectScript}
        onTestRoom={props.onTestRoom}
        onCreate={props.onWizardCreate}
      />
    </main>
  );
}
