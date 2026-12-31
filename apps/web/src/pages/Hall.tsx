import { useCallback, useEffect, useState } from 'react';
import type { GameView } from '@botc/contracts';
import * as api from '../api';
import { Badge } from '../components/ui/Badge';
import { Drawer } from '../components/ui/Drawer';
import { textOf } from '../lib/errorCodes';

interface Props {
  /** `/g/:code` 或 `?room=CODE` 深链：打开对应房间详情，由详情里的按钮决定加入或旁观。 */
  deepLink: string | null;
  /** `/g/:code` 属于"直接打开房间页"：未登录先去登录，登录后回原地址。 */
  deepLinkRequiresLogin: boolean;
  onClearDeepLink: () => void;
  onEnter: (gameId: string, view: GameView) => void;
  onNavigate: (path: string) => void;
}

type Filter = 'all' | 'waiting' | 'playing';

const STATUS_TEXT: Record<api.RoomSummary['status'], string> = {
  waiting: '等待中',
  playing: '游戏中',
  ended: '已结束',
};

/** 卡片第四行：可加入条件（设计 §15.2）。 */
function availabilityOf(room: api.RoomSummary): { text: string; warn: boolean } {
  if (room.status === 'ended') return { text: '对局已结束 · 仅回看', warn: true };
  if (room.status === 'playing') {
    return {
      text:
        room.spectatorVision === 'storyteller'
          ? '对局进行中 · 可旁观（说书人视野）'
          : '对局进行中 · 可旁观',
      warn: room.spectatorVision === 'storyteller',
    };
  }
  if (room.seated >= room.maxPlayers) return { text: '已满员 · 可旁观', warn: true };
  if (room.hasPassword) return { text: '可加入 · 需口令', warn: false };
  return { text: `可加入 · 还剩 ${room.maxPlayers - room.seated} 个座位`, warn: false };
}

/** 大厅（§2.17 / 设计 §15.2）：先浏览再进详情，加入动作只在详情底部。 */
export function Hall({
  deepLink,
  deepLinkRequiresLogin,
  onClearDeepLink,
  onEnter,
  onNavigate,
}: Props) {
  const [me, setMe] = useState<api.AuthUser | null>(null);
  const [rooms, setRooms] = useState<api.RoomSummary[] | null>(null);
  const [stale, setStale] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [detail, setDetail] = useState<api.RoomDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const result = await api.listRooms({ status: 'all', limit: 50 });
    if (!result.ok) {
      // 拉取失败保留上次列表，只提示可能过期（设计 §15.10）。
      setStale(true);
      setError(textOf(result.error));
      return;
    }
    setRooms(result.rooms);
    setStale(false);
  }, []);

  useEffect(() => {
    void api.authMe().then((result) => {
      if (result.ok) setMe(result.user);
    });
    void refresh();
  }, [refresh]);

  // 房间深链：直接按房间码取详情（不依赖列表是否已翻到这一页），加入仍走详情按钮。
  // `/g/:code` 是需要登录的房间页：匿名先跳登录，登录后由 `next` 回到原地址。
  useEffect(() => {
    if (!deepLink) return;
    let alive = true;
    setError(null);
    setDetailBusy(true);
    void (async () => {
      if (deepLinkRequiresLogin) {
        const auth = await api.authMe();
        if (!alive) return;
        if (!auth.ok) {
          onNavigate(`/login?next=${encodeURIComponent(`/g/${deepLink}`)}`);
          return;
        }
        setMe(auth.user);
      }
      const result = await api.getRoomByCode(deepLink);
      if (!alive) return;
      setDetailBusy(false);
      if (!result.ok) {
        setError(textOf(result.error));
        return;
      }
      setPasswordOpen(false);
      setPassword('');
      setPasswordError(null);
      setDetail(result.room);
    })();
    return () => {
      alive = false;
    };
  }, [deepLink, deepLinkRequiresLogin, onNavigate]);

  const openDetail = async (room: api.RoomSummary) => {
    setError(null);
    setPasswordOpen(false);
    setPassword('');
    setPasswordError(null);
    // 先显示卡片已有信息，再用详情补齐公开设置。
    setDetail({ ...room, settings: { ...emptySettings(room) } });
    setDetailBusy(true);
    const result = await api.getRoom(room.id);
    setDetailBusy(false);
    if (result.ok) setDetail(result.room);
    else setError(textOf(result.error));
  };

  const closeDetail = () => {
    setDetail(null);
    setPasswordOpen(false);
    setPassword('');
    setPasswordError(null);
    // 深链打开时关闭抽屉要回到大厅，避免地址栏还停在房间详情上。
    if (deepLink) onClearDeepLink();
  };

  const ensureAccount = async (): Promise<api.AuthUser | null> => {
    if (me) return me;
    const result = await api.authMe();
    if (!result.ok) return null;
    setMe(result.user);
    return result.user;
  };

  const join = async (as: 'seat' | 'spectator', secret: string | null) => {
    if (!detail) return;
    const current = await ensureAccount();
    if (!current) {
      // 加入座位/旁观都需要登录；登录后回到这个房间页。
      onNavigate(`/login?next=${encodeURIComponent(`/g/${detail.roomCode}`)}`);
      return;
    }
    setDetailBusy(true);
    setError(null);
    const result = await api.joinRoom(detail.id, {
      as,
      ...(secret ? { password: secret } : {}),
    });
    setDetailBusy(false);
    if (!result.ok) {
      if (result.error.code === 'ROOM_PASSWORD_INVALID') {
        setPasswordError(textOf(result.error));
        setPasswordOpen(true);
        return;
      }
      if (result.error.code === 'AUTH_REQUIRED') {
        onNavigate(`/login?next=${encodeURIComponent(`/g/${detail.roomCode}`)}`);
        return;
      }
      setError(textOf(result.error));
      return;
    }
    setPasswordOpen(false);
    setPasswordError(null);
    history.replaceState(null, '', `/g/${result.roomCode}`);
    onEnter(result.gameId, result.view);
  };

  const startJoin = () => {
    if (!detail) return;
    const as: 'seat' | 'spectator' =
      detail.status === 'waiting' && detail.seated < detail.maxPlayers ? 'seat' : 'spectator';
    if (detail.hasPassword) {
      setPassword('');
      setPasswordError(null);
      setPasswordOpen(true);
      return;
    }
    void join(as, null);
  };

  const submitPassword = () => {
    if (!detail) return;
    const as: 'seat' | 'spectator' =
      detail.status === 'waiting' && detail.seated < detail.maxPlayers ? 'seat' : 'spectator';
    void join(as, password);
  };

  const visible =
    rooms?.filter((room) =>
      filter === 'all'
        ? true
        : filter === 'waiting'
          ? room.status === 'waiting'
          : room.status === 'playing',
    ) ?? [];
  const waiting = rooms?.filter((room) => room.status === 'waiting').length ?? 0;
  const playing = rooms?.filter((room) => room.status === 'playing').length ?? 0;

  return (
    <main className="hall">
      <header className="hall-head">
        <div>
          <h1 className="page-title">游戏大厅</h1>
          <p className="panel-hint">
            所有开放房间都在这里。点卡片查看设置，再决定加入或旁观；房间码深链直接打开对应房间。
          </p>
        </div>
        <div className="row-gap">
          {me?.role === 'admin' ? (
            <button
              type="button"
              className="btn btn-ghost admin-entry"
              data-testid="hall-admin-entry"
              onClick={() => onNavigate('/admin/users')}
            >
              用户管理
            </button>
          ) : null}
          {me ? (
            <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/me')}>
              {me.nickname}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-ghost"
              data-testid="hall-login"
              onClick={() => onNavigate('/login')}
            >
              登录
            </button>
          )}
        </div>
      </header>

      <div className="hall-toolbar">
        <div className="entry-tabs" role="tablist" aria-label="筛选房间">
          {(
            [
              ['all', '全部', rooms?.length ?? 0],
              ['waiting', '等待中', waiting],
              ['playing', '游戏中', playing],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              className="entry-tab"
              aria-selected={filter === key}
              data-testid={`hall-filter-${key}`}
              onClick={() => setFilter(key)}
            >
              {label}
              <span className="tab-count">{count}</span>
            </button>
          ))}
        </div>
        <span className="hall-toolbar-fill" />
        {stale ? (
          <span className="inline-note" data-testid="hall-stale">
            数据可能过期
          </span>
        ) : null}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          data-testid="hall-refresh"
          disabled={rooms === null}
          onClick={() => void refresh()}
        >
          刷新
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="hall-create"
          onClick={() => {
            void ensureAccount().then((current) =>
              onNavigate(current ? '/create' : '/login?next=%2Fcreate'),
            );
          }}
        >
          创建房间
        </button>
      </div>

      {error && !detail ? (
        <p className="inline-error" data-testid="hall-error">
          {error}
        </p>
      ) : null}

      {rooms === null ? (
        <p className="panel-hint" data-testid="hall-loading">
          正在同步房间列表…
        </p>
      ) : visible.length === 0 ? (
        <div className="empty-state" data-testid="hall-empty">
          <p className="empty-title">还没有开放的房间</p>
          <p className="empty-hint">房间会出现在这里。也可以现在建一间，把房间码发给朋友。</p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              void ensureAccount().then((current) =>
                onNavigate(current ? '/create' : '/login?next=%2Fcreate'),
              );
            }}
          >
            创建房间
          </button>
        </div>
      ) : (
        <div className="hall-grid" data-testid="hall-grid">
          {visible.map((room) => {
            const full = room.seated >= room.maxPlayers;
            const pct = Math.round((room.seated / room.maxPlayers) * 100);
            const avail = availabilityOf(room);
            return (
              <article
                key={room.id}
                className={`room-card ${room.status === 'playing' ? 'is-ingame' : ''} ${
                  full || room.status === 'ended' ? 'is-full' : ''
                }`}
                role="button"
                tabIndex={0}
                data-testid={`hall-card-${room.roomCode}`}
                aria-label={`房间 ${room.roomCode}，${room.scriptName}，${STATUS_TEXT[room.status]}，${room.seated} / ${room.maxPlayers} 人`}
                onClick={() => void openDetail(room)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') void openDetail(room);
                }}
              >
                <div className="room-top">
                  <span className="room-code-chip">{room.roomCode}</span>
                  <Badge
                    tone={
                      room.status === 'waiting'
                        ? 'accent'
                        : room.status === 'playing'
                          ? 'info'
                          : 'neutral'
                    }
                  >
                    {STATUS_TEXT[room.status]}
                  </Badge>
                  {room.hasPassword ? <span className="room-lock">需口令</span> : null}
                </div>
                <div className="room-main">
                  <div className="room-script">
                    {room.scriptName}
                    {room.scriptIsCustom ? <span className="badge">自定义</span> : null}
                  </div>
                  <div className="room-st">
                    说书人 <b>{room.stNickname || '未命名'}</b>
                    {room.status === 'playing' ? ` · 第 ${room.day} 天` : ''}
                  </div>
                </div>
                <div className="room-foot">
                  <div className="room-seats">
                    <span className={`seat-count ${full ? 'is-full' : ''}`}>
                      {room.seated}
                      <span> / {room.maxPlayers}</span>
                    </span>
                    <span className="seatbar" aria-hidden="true">
                      <i style={{ width: `${pct}%` }} />
                    </span>
                    {full ? <span className="badge badge-warning">满员</span> : null}
                  </div>
                  <div className={`room-avail ${avail.warn ? 'is-warn' : ''}`}>
                    <span>{avail.text}</span>
                    <span className="room-chev" aria-hidden="true">
                      ›
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <Drawer
        open={Boolean(detail)}
        title={detail ? `房间 ${detail.roomCode}` : '房间详情'}
        onClose={closeDetail}
      >
        {detail ? (
          <div className="room-detail" data-testid="room-detail">
            <div className="detail-hero">
              <h2 className="detail-title">{detail.scriptName}</h2>
              <div className="row-gap">
                <Badge tone={detail.scriptIsCustom ? 'accent' : 'neutral'}>
                  {detail.scriptIsCustom ? '自定义剧本' : '内置剧本'}
                </Badge>
                <Badge tone={detail.status === 'waiting' ? 'accent' : 'info'}>
                  {STATUS_TEXT[detail.status]}
                  {detail.status === 'playing' ? ` · 第 ${detail.day} 天` : ''}
                </Badge>
                <span className="panel-hint">说书人 {detail.stNickname || '未命名'}</span>
              </div>
            </div>

            <section className="detail-section">
              <h3 className="detail-h">房间设置</h3>
              <dl className="settings-list">
                <div className="settings-row">
                  <dt>剧本</dt>
                  <dd>{detail.scriptName}</dd>
                </div>
                <div className="settings-row">
                  <dt>人数上限</dt>
                  <dd>
                    {detail.settings.maxPlayers} 人
                    <span className="dd-note">
                      已就座 {detail.seated} / {detail.maxPlayers}
                    </span>
                  </dd>
                </div>
                <div className="settings-row">
                  <dt>私聊可见性</dt>
                  <dd>
                    {detail.settings.whisperVisibility === 'public'
                      ? '公开 · 谁和谁私聊对所有人可见'
                      : '隐藏 · 仅当事人与说书人知道'}
                  </dd>
                </div>
                <div className="settings-row">
                  <dt>旁观者视野</dt>
                  <dd>
                    {detail.settings.spectatorVision === 'storyteller' ? (
                      <>
                        <Badge tone="warning">说书人视野</Badge>
                        <span className="dd-note">可见全部身份与夜间行动</span>
                      </>
                    ) : (
                      '玩家视野 · 仅公开信息'
                    )}
                  </dd>
                </div>
                <div className="settings-row">
                  <dt>投票公开</dt>
                  <dd>全程公开 · 即时可见，不可撤回</dd>
                </div>
                <div className="settings-row">
                  <dt>房间口令</dt>
                  <dd>{detail.hasPassword ? '已设置 · 加入时输入' : '未设置'}</dd>
                </div>
              </dl>
            </section>

            {detail.settings.spectatorVision === 'storyteller' ? (
              <div className="warn-note" data-testid="room-st-vision-note">
                <span aria-hidden="true">!</span>
                <span>
                  <b>说书人视野旁观＝能看到全部身份。</b>
                  真实角色、夜间唤醒与状态标记都会直接展示；对局进行中进入会剧透，建议只用于复盘或教学。
                </span>
              </div>
            ) : (
              <div className="inline-note">
                <span aria-hidden="true">i</span>
                <span>以玩家视野旁观：只看到公开信息，与普通玩家相同，不会剧透。</span>
              </div>
            )}

            {detail.seated >= detail.maxPlayers && detail.status === 'waiting' ? (
              <div className="inline-note">
                <span aria-hidden="true">i</span>
                <span>
                  房间已满（{detail.seated}/{detail.maxPlayers}
                  ）。可以先旁观等待空位，有人离开后需重新点击加入。
                </span>
              </div>
            ) : null}

            {!me ? (
              <p className="panel-hint" data-testid="room-login-hint">
                加入座位或旁观需要先登录；登录后会回到这个房间。
              </p>
            ) : null}

            {error ? (
              <p className="inline-error" data-testid="room-error">
                {error}
              </p>
            ) : null}

            <button
              type="button"
              className="btn btn-primary btn-block"
              data-testid="room-join"
              disabled={detailBusy || detail.status === 'ended'}
              onClick={startJoin}
            >
              {detail.status === 'ended'
                ? '对局已结束'
                : detail.status === 'waiting' && detail.seated < detail.maxPlayers
                  ? detail.hasPassword
                    ? '输入口令并加入'
                    : '加入房间'
                  : detail.hasPassword
                    ? '输入口令旁观'
                    : '旁观对局'}
            </button>
            <p className="panel-hint">
              {detail.hasPassword
                ? '加入时需要输入房间口令；口令错误与房间不存在返回同一条提示。'
                : '加入后按当前阶段进入座位或旁观；断线 10 分钟内可回到原座位。'}
            </p>
          </div>
        ) : null}
      </Drawer>

      {passwordOpen && detail ? (
        <div
          className="modal-scrim"
          role="presentation"
          onClick={() => {
            setPasswordOpen(false);
            setPasswordError(null);
          }}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="room-password-title"
            data-testid="room-password-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div>
              <p className="panel-hint">房间 {detail.roomCode}</p>
              <h3 id="room-password-title">输入房间口令</h3>
            </div>
            <p className="panel-hint">
              {detail.scriptName} · 说书人 {detail.stNickname || '未命名'}
              。口令由房主设置，区分大小写。
            </p>
            <label className="field">
              <span>口令</span>
              <input
                data-testid="room-password-input"
                type="password"
                autoComplete="off"
                value={password}
                aria-invalid={passwordError !== null}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="请输入房间口令"
              />
              {passwordError ? (
                <span className="hint-danger" data-testid="room-password-error">
                  {passwordError}
                </span>
              ) : (
                <span className="panel-hint">为防探测，口令错误时不会区分房间是否存在。</span>
              )}
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setPasswordOpen(false);
                  setPasswordError(null);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="room-password-submit"
                disabled={detailBusy || password.length === 0}
                onClick={submitPassword}
              >
                {detailBusy ? '验证中…' : '加入'}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </main>
  );
}

/** 详情加载前的占位：用卡片已知字段撑住布局，避免抽屉闪空。 */
function emptySettings(room: api.RoomSummary): api.PublicSettings {
  return {
    maxPlayers: room.maxPlayers,
    spectatorVision: 'player',
    whisperVisibility: 'public',
    playerWhisperEnabled: true,
    hasPassword: room.hasPassword,
  };
}
