import { useCallback, useEffect, useState } from 'react';
import type { GameView } from '@botc/contracts';
import * as api from '../api';
import { EntryCard } from '../components/lobby/EntryCard';
import { COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';

interface Props {
  onEnter: (gameId: string, view: GameView) => void;
  onNavigate: (path: string) => void;
}

/**
 * 建房页（`/create`）：账号、剧本库、导入与建房。
 * 加入房间不再在这里输入邀请码——统一走大厅卡片或 `/g/:code`、`?room=CODE` 深链。
 */
export function Create({ onEnter, onNavigate }: Props) {
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [config, setConfig] = useState<api.AppConfig | null>(null);
  const [nickname, setNickname] = useState(() => localStorage.getItem('botc.nickname') ?? '');
  const [testRoom, setTestRoom] = useState(false);
  const [scripts, setScripts] = useState<api.ScriptSummary[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState('');
  const [scriptDetail, setScriptDetail] = useState<api.ScriptDetail | null>(null);
  const [importText, setImportText] = useState('');
  const [importIssues, setImportIssues] = useState<api.ScriptIssue[]>([]);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [shareImport, setShareImport] = useState(false);
  const [brokenIcons, setBrokenIcons] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshAuth = useCallback(async () => {
    const result = await api.authMe();
    setMe(result.ok ? result.user : null);
  }, []);

  useEffect(() => {
    void refreshAuth();
    void api.getConfig().then((result) => {
      if (!result.ok) return;
      setConfig(result.config);
      // 服务端关了测试机器人就别保留勾选，避免 isTest 被静默改成 false。
      if (!result.config.testBots) setTestRoom(false);
    });
  }, [refreshAuth]);

  useEffect(() => {
    // 账号昵称是服务端事实：进入建房页时以它为准，避免沿用本机缓存的旧游客昵称。
    if (me?.kind === 'account') setNickname(me.nickname);
  }, [me]);

  const refreshScripts = useCallback(async () => {
    const result = await api.getScripts();
    if (!result.ok) return;
    setScripts(result.scripts);
    setSelectedScriptId(
      (current) =>
        current ||
        result.scripts.find((script) => script.source === 'builtin')?.id ||
        result.scripts[0]?.id ||
        '',
    );
  }, []);

  useEffect(() => {
    void refreshScripts();
  }, [refreshScripts, me?.userId]);

  useEffect(() => {
    setBrokenIcons(0);
    if (!selectedScriptId) {
      setScriptDetail(null);
      return;
    }
    void api.getScript(selectedScriptId).then((result) => {
      if (result.ok) setScriptDetail(result.script);
    });
  }, [selectedScriptId]);

  const run = async (task: () => Promise<{ ok: boolean; error?: api.ApiError }>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      if (!result.ok) setError(textOf(result.error));
      return result;
    } finally {
      setBusy(false);
    }
  };

  const remember = (name: string) => {
    localStorage.setItem('botc.nickname', name);
    setMe((current) =>
      current && current.kind !== 'guest'
        ? { ...current, nickname: name }
        : (current ?? {
            userId: '',
            nickname: name,
            kind: 'guest',
            email: null,
            emailVerified: false,
            role: 'user',
          }),
    );
  };

  const enter = (gameId: string, view: GameView) => {
    history.replaceState(null, '', `/g/${view.roomCode}`);
    onEnter(gameId, view);
  };

  const create = (settings?: { whisperVisibility: 'public' | 'hidden' }) =>
    void run(async () => {
      const name = nickname.trim();
      if (!name) {
        setError(COPY.nicknameRequired);
        return { ok: false as const };
      }
      const result = await api.createGame(name, {
        isTest: testRoom,
        scriptId: selectedScriptId || undefined,
        settings,
      });
      if (!result.ok) return result;
      remember(name);
      enter(result.gameId, result.view);
      return result;
    });

  const importScript = () =>
    void run(async () => {
      setImportIssues([]);
      setImportNote(null);
      const json = importText.trim();
      if (!json) {
        setError('请粘贴或选择剧本 JSON');
        return { ok: false as const };
      }
      const result = await api.importScript(
        json,
        shareImport && Boolean(config?.allowGlobalScripts),
      );
      setImportIssues((result as { issues?: api.ScriptIssue[] }).issues ?? []);
      if (!result.ok) return result;
      setImportNote(
        `已导入 ${result.script.name} v${result.script.version} · ${result.script.roleCount} 个角色`,
      );
      setSelectedScriptId(result.script.id);
      await refreshScripts();
      return result;
    });

  const share = (script: api.ScriptSummary) =>
    void run(async () => {
      const result = await api.shareScript(script.id, script.visibility !== 'shared');
      if (result.ok) await refreshScripts();
      return result;
    });

  return (
    <EntryCard
      me={me}
      config={config}
      nickname={nickname}
      testRoom={testRoom}
      error={error}
      busy={busy}
      scripts={scripts}
      selectedScriptId={selectedScriptId}
      scriptDetail={scriptDetail}
      importText={importText}
      importIssues={importIssues}
      importNote={importNote}
      shareImport={shareImport}
      brokenIcons={brokenIcons}
      onNickname={setNickname}
      onTestRoom={setTestRoom}
      onNavigate={onNavigate}
      onSelectScript={setSelectedScriptId}
      onShareScript={share}
      onImportText={setImportText}
      onImportFile={(file) => {
        if (!file) return;
        void file.text().then((text) => {
          setImportText(text);
          setImportIssues([]);
          setImportNote(null);
        });
      }}
      onImportShare={setShareImport}
      onImport={importScript}
      onIconBroken={() => setBrokenIcons((count) => count + 1)}
      onCreate={create}
      onWizardCreate={(visibility) => create({ whisperVisibility: visibility })}
    />
  );
}
