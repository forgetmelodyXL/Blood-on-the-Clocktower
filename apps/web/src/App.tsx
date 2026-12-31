import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { channelIdKey, type ChannelId, type ChatMessage, type CommandType } from '@botc/contracts';
import type { GameView } from '@botc/contracts';
import * as api from './api';
import { Toast } from './components/ui/Toast';
import type { ConnectionStatus } from './components/shell/TopBar';
import { textOf } from './lib/errorCodes';
import { Create } from './pages/Create';
import { Hall } from './pages/Hall';
import { Log } from './pages/Log';
import { Room } from './pages/Room';
import { SiteFooter } from './components/shell/SiteFooter';

/** 账号三页按路由拆包（§2.15.13）：不把魔典相关 bundle 带进登录/注册/主页。 */
const Login = lazy(() => import('./pages/Login').then((module) => ({ default: module.Login })));
const Register = lazy(() =>
  import('./pages/Register').then((module) => ({ default: module.Register })),
);
const Me = lazy(() => import('./pages/Me').then((module) => ({ default: module.Me })));
/** 首次安装与用户管理独立拆包：不把魔典相关代码带进安装页。 */
const Setup = lazy(() => import('./pages/Setup').then((module) => ({ default: module.Setup })));
const AdminUsers = lazy(() =>
  import('./pages/AdminUsers').then((module) => ({ default: module.AdminUsers })),
);

type Page = 'hall' | 'create' | 'login' | 'register' | 'me' | 'setup' | 'admin' | null;

/** `/g/:roomCode/log`：日志页的唯一深链入口（房内顶栏 pushState 进入）。 */
function logRoomOf(pathname: string): string | null {
  const match = /^\/g\/([A-Za-z0-9]+)\/log\/?$/.exec(pathname);
  return match ? match[1]!.toUpperCase() : null;
}

/**
 * 房间深链：`/g/:code` 与 `?room=CODE` 都只定位房间详情/加入，
 * 不再有"输入邀请码直接入房"的入口（房间码不是邀请码）。
 */
function deepLinkOf(pathname: string, search: string): string | null {
  const match = /^\/g\/([A-Za-z0-9]+)\/?$/.exec(pathname);
  if (match) return match[1]!.toUpperCase();
  const code = new URLSearchParams(search).get('room')?.trim();
  return code ? code.toUpperCase() : null;
}

function pageOf(pathname: string): Page {
  const path = pathname.replace(/\/+$/, '') || '/';
  // 首页即大厅；`/hall` 保留为等价路径。
  if (path === '/' || path === '/hall') return 'hall';
  if (path === '/create') return 'create';
  if (path === '/login') return 'login';
  if (path === '/register') return 'register';
  if (path === '/me') return 'me';
  if (path === '/setup') return 'setup';
  if (path === '/admin/users') return 'admin';
  return null;
}

export default function App() {
  const [view, setView] = useState<GameView | null>(null);
  const [gameId, setGameId] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState<ConnectionStatus>('online');
  const [retryCount, setRetryCount] = useState(0);
  const [nextRetryAt, setNextRetryAt] = useState<number | null>(null);
  const [logRoom, setLogRoom] = useState<string | null>(() => logRoomOf(location.pathname));
  const [page, setPage] = useState<Page>(() => pageOf(location.pathname));
  const [deepLink, setDeepLink] = useState<string | null>(() =>
    deepLinkOf(location.pathname, location.search),
  );
  const viewRef = useRef<GameView | null>(null);
  const offsetRef = useRef<number | null>(null);
  const socketRef = useRef<Socket | null>(null);

  /**
   * 快照自带 `serverNow`，用差值校准本地时钟；`seq` 单调，迟到的小序号快照直接丢弃。
   * offset 取历史最小值：迟到快照的 serverNow 偏旧，若直接覆盖会让倒计时/耳语计时回跳。
   */
  const applyView = useCallback((next: GameView) => {
    const current = viewRef.current;
    if (current && next.gameId === current.gameId && next.seq < current.seq) return;
    if (!current || next.gameId !== current.gameId) offsetRef.current = null;
    const candidate = Date.now() - next.serverNow;
    offsetRef.current =
      offsetRef.current === null ? candidate : Math.min(offsetRef.current, candidate);
    viewRef.current = next;
    setOffset(offsetRef.current);
    setView(next);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!gameId) return;
    const socket = io({ withCredentials: true });
    socketRef.current = socket;
    let attempt = 0;

    socket.on('connect', () => {
      attempt = 0;
      setRetryCount(0);
      setNextRetryAt(null);
      setConnection('online');
      socket.emit('game.join', { gameId });
    });
    socket.on('disconnect', () => {
      setConnection('offline');
    });
    socket.io.on('reconnect_attempt', (count: number) => {
      attempt = count;
      setConnection('reconnecting');
      setRetryCount(count);
      setNextRetryAt(Date.now() + Math.min(8_000, 1_000 * 2 ** Math.min(count, 3)));
    });
    socket.on('connect_error', () => {
      setConnection((current) => (current === 'online' ? 'reconnecting' : current));
      setRetryCount(attempt);
    });
    socket.on('view', (next: GameView) => applyView(next));
    socket.on('presence.changed', ({ seat, connected }: { seat: number; connected: boolean }) => {
      const current = viewRef.current;
      if (!current) return;
      applyView({
        ...current,
        seats: current.seats.map((item) => (item.index === seat ? { ...item, connected } : item)),
      } as GameView);
    });
    socket.on('event', (envelope: { type: string; payload: unknown; ts: number }) => {
      if (envelope.type !== 'ChatMessageSent') return;
      const payload = envelope.payload as {
        messageId: string;
        channel: ChannelId;
        senderSeat: number | null;
        text: string;
        system?: boolean;
      };
      setLiveMessages((current) => [
        ...current.slice(-299),
        {
          id: payload.messageId,
          channel: channelIdKey(payload.channel),
          senderSeat: payload.senderSeat,
          text: payload.text,
          at: envelope.ts,
          ...(payload.system ? { system: true } : {}),
        },
      ]);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [gameId, applyView]);

  useEffect(() => {
    const offline = () => setConnection('offline');
    const online = () => {
      setConnection('reconnecting');
      setNextRetryAt(Date.now() + 1_000);
      socketRef.current?.connect();
    };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, []);

  const runCommand = useCallback(
    async (type: CommandType, payload: unknown = {}) => {
      if (!gameId) return { ok: false as const, code: 'GAME_NOT_FOUND' };
      setBusy(true);
      try {
        const result = await api.sendCommand(gameId, type, payload);
        if (result.ok) {
          applyView(result.view);
          return { ok: true as const };
        }
        setMessage(textOf(result.error));
        if (
          result.error.code === 'CONFLICT_REVISION' ||
          result.error.code === 'PHASE_NOT_ALLOWED'
        ) {
          const snapshot = await api.getView(gameId);
          if (snapshot.ok) applyView(snapshot.view);
        }
        return { ok: false as const, code: result.error.code };
      } finally {
        setBusy(false);
      }
    },
    [gameId, applyView],
  );

  const command = useCallback(
    (type: CommandType, payload?: unknown) => {
      void runCommand(type, payload);
    },
    [runCommand],
  );

  const sendChat = useCallback(
    (channel: string, text: string) =>
      runCommand('chat.send', { channel, text }).then((result) => ({
        ok: result.ok,
        code: 'code' in result ? result.code : undefined,
      })),
    [runCommand],
  );

  const exportReview = async (reveal: boolean) => {
    if (!gameId || !view) return;
    setBusy(true);
    try {
      const response = await fetch(api.reviewPath(gameId, reveal), { credentials: 'include' });
      const text = await response.text();
      if (!response.ok) {
        const body = JSON.parse(text) as { error?: api.ApiError };
        setMessage(textOf(body.error));
        return;
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `botc-review-${view.roomCode}${reveal ? '-reveal' : ''}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  };

  const switchScript = (scriptId: string) => {
    if (!gameId) return;
    void (async () => {
      const result = await api.switchScript(gameId, scriptId);
      if (result.ok) applyView(result.view);
      else setMessage(textOf(result.error));
    })();
  };

  /** 设置/清除房间口令：成功后拉一次权威快照（`room.hasPassword` 随之更新）。 */
  const changeRoomPassword = useCallback(
    async (password: string | null) => {
      if (!gameId) return { ok: false as const, code: 'GAME_NOT_FOUND' };
      const result = await api.setRoomPassword(gameId, password);
      if (!result.ok) {
        setMessage(textOf(result.error));
        return { ok: false as const, code: result.error.code };
      }
      const snapshot = await api.getView(gameId);
      if (snapshot.ok) applyView(snapshot.view);
      return { ok: true as const };
    },
    [gameId, applyView],
  );

  const enter = (id: string, next: GameView) => {
    // 从大厅/入口进入房间时必须退出页面态，否则 Hall 仍会按 page==='hall' 渲染。
    setPage(null);
    setLogRoom(null);
    setDeepLink(null);
    setLiveMessages([]);
    setGameId(id);
    applyView(next);
  };

  const leave = () => {
    setView(null);
    viewRef.current = null;
    setGameId(null);
    setLiveMessages([]);
    history.replaceState(null, '', '/');
    setPage('hall');
    setLogRoom(null);
    setDeepLink(null);
  };

  /** 账号三页只改 pathname，不整页刷新；房间/日志深链继续由既有状态处理。 */
  const navigate = useCallback((path: string) => {
    const url = new URL(path, location.origin);
    history.pushState(null, '', path);
    setPage(pageOf(url.pathname));
    setLogRoom(logRoomOf(url.pathname));
    setDeepLink(deepLinkOf(url.pathname, url.search));
  }, []);

  useEffect(() => {
    const onPop = () => {
      setPage(pageOf(location.pathname));
      setLogRoom(logRoomOf(location.pathname));
      setDeepLink(deepLinkOf(location.pathname, location.search));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openLog = () => {
    if (!view) return;
    history.pushState({ log: true }, '', `/g/${view.roomCode}/log`);
    setLogRoom(view.roomCode);
  };

  /** 关闭日志：回到房内并保留原视角与阶段（不重开对局、不重置滚动）。 */
  const closeLog = () => {
    if ((history.state as { log?: boolean } | null)?.log) {
      history.back();
      return;
    }
    const back = logRoom ? `/hall?room=${logRoom}` : '/hall';
    history.replaceState(null, '', back);
    setPage('hall');
    setLogRoom(null);
    setDeepLink(logRoom);
  };

  // `/g/:code` 是"直接打开房间页"，需要登录；`?room=CODE` 只是大厅里的详情浏览。
  const deepLinkRequiresLogin = /^\/g\/[A-Za-z0-9]+\/?$/.test(location.pathname);

  // 安装页是独立 shell（设计 §19）：不渲染站点页脚与任何游戏导航。
  if (page === 'setup') {
    return (
      <Suspense fallback={<p className="panel-hint">正在加载安装向导…</p>}>
        <Setup onNavigate={navigate} />
      </Suspense>
    );
  }

  return (
    <div className={`app-root ${page ? 'is-page' : view || logRoom ? 'is-room' : 'is-page'}`}>
      <div className="app-content">
        {page ? (
          page === 'hall' ? (
            <Hall
              deepLink={deepLink}
              deepLinkRequiresLogin={deepLinkRequiresLogin}
              onClearDeepLink={() => {
                history.replaceState(null, '', '/hall');
                setDeepLink(null);
              }}
              onEnter={enter}
              onNavigate={navigate}
            />
          ) : (
            <Suspense fallback={<p className="panel-hint">正在加载账号页面…</p>}>
              {page === 'create' ? (
                <Create onEnter={enter} onNavigate={navigate} />
              ) : page === 'login' ? (
                <Login onNavigate={navigate} />
              ) : page === 'register' ? (
                <Register onNavigate={navigate} />
              ) : page === 'admin' ? (
                <AdminUsers onNavigate={navigate} />
              ) : (
                <Me onNavigate={navigate} />
              )}
            </Suspense>
          )
        ) : logRoom ? (
          <Log roomKey={logRoom} inRoom={Boolean(view)} onBack={closeLog} />
        ) : view ? (
          <Room
            view={view}
            busy={busy}
            offline={connection !== 'online'}
            offset={offset}
            liveMessages={liveMessages}
            connection={connection}
            retryCount={retryCount}
            nextRetryAt={nextRetryAt}
            onRetry={() => {
              socketRef.current?.connect();
            }}
            onLeave={leave}
            onCommand={command}
            onSend={sendChat}
            onExport={(reveal) => void exportReview(reveal)}
            onSwitchScript={switchScript}
            onSetPassword={changeRoomPassword}
            onOpenLog={openLog}
          />
        ) : (
          <Hall
            deepLink={deepLink}
            deepLinkRequiresLogin={deepLinkRequiresLogin}
            onClearDeepLink={() => {
              history.replaceState(null, '', '/hall');
              setDeepLink(null);
            }}
            onEnter={enter}
            onNavigate={navigate}
          />
        )}
      </div>
      <SiteFooter />
      {message ? <Toast message={message} onClose={() => setMessage(null)} /> : null}
    </div>
  );
}
