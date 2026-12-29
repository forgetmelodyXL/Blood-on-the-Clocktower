import { useCallback, useEffect, useState } from 'react';
import type { GameView } from '@botc/contracts';
import * as api from '../api';
import { EntryCard } from '../components/lobby/EntryCard';
import { COPY } from '../lib/copy';
import { textOf } from '../lib/errorCodes';

interface Props {
  onEnter: (gameId: string, view: GameView) => void;
}

/** 入口页容器：账号、剧本库、导入、建房/加入（访客优先）。 */
export function Index({ onEnter }: Props) {
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [config, setConfig] = useState<api.AppConfig | null>(null);
  const [nickname, setNickname] = useState(() => localStorage.getItem('botc.nickname') ?? '');
  const [roomInput, setRoomInput] = useState(
    () => new URLSearchParams(location.search).get('room') ?? '',
  );
  const [testRoom, setTestRoom] = useState(false);
  const [scripts, setScripts] = useState<api.ScriptSummary[]>([]);
  const [selectedScriptId, setSelectedScriptId] = useState('');
  const [scriptDetail, setScriptDetail] = useState<api.ScriptDetail | null>(null);
  const [importText, setImportText] = useState('');
  const [importIssues, setImportIssues] = useState<api.ScriptIssue[]>([]);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [shareImport, setShareImport] = useState(false);
  const [brokenIcons, setBrokenIcons] = useState(0);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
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

  const auth = async (
    mode: 'login' | 'register' | 'recover',
    username: string,
    password: string,
    code: string,
  ): Promise<{ ok: boolean; message?: string }> => {
    setBusy(true);
    setRecoveryCode(null);
    try {
      if (mode === 'recover') {
        const result = await api.recover(username, code, password);
        if (!result.ok) return { ok: false, message: textOf(result.error) };
        setRecoveryCode(result.recoveryCode);
        return { ok: true };
      }
      const result =
        mode === 'register'
          ? await api.register(username, password, nickname.trim() || undefined)
          : await api.login(username, password);
      if (!result.ok) return { ok: false, message: textOf(result.error) };
      setMe(result.user);
      const issued = (result as { recoveryCode?: string }).recoveryCode;
      if (issued) setRecoveryCode(issued);
      return { ok: true };
    } finally {
      setBusy(false);
    }
  };

  const upgrade = async (username: string, password: string) => {
    setBusy(true);
    try {
      const result = await api.upgrade(username, password);
      if (!result.ok) return { ok: false, message: textOf(result.error) };
      setMe(result.user);
      setRecoveryCode(result.recoveryCode);
      return { ok: true };
    } finally {
      setBusy(false);
    }
  };

  const logout = () =>
    void run(async () => {
      await api.logout();
      setMe((current) => (current ? { ...current, kind: 'guest', username: null } : current));
      return { ok: true as const };
    });

  const remember = (name: string) => {
    localStorage.setItem('botc.nickname', name);
    setMe((current) =>
      current && current.kind !== 'guest'
        ? { ...current, nickname: name }
        : { userId: current?.userId ?? '', nickname: name, kind: 'guest', username: null },
    );
  };

  const enter = (gameId: string, view: GameView) => {
    history.replaceState(null, '', `?room=${view.roomCode}`);
    setRoomInput(view.roomCode);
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

  const join = () =>
    void run(async () => {
      const name = nickname.trim();
      const code = roomInput.trim().toUpperCase();
      if (!name) {
        setError(COPY.nicknameRequired);
        return { ok: false as const };
      }
      if (!code) {
        setError(COPY.roomCodeRequired);
        return { ok: false as const };
      }
      const result = await api.joinGame(code, name);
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
      recoveryCode={recoveryCode}
      nickname={nickname}
      roomInput={roomInput}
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
      onRoomInput={setRoomInput}
      onTestRoom={setTestRoom}
      onAuth={auth}
      onUpgrade={upgrade}
      onLogout={logout}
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
      onJoin={join}
    />
  );
}
