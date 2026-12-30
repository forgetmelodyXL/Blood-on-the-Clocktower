import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LogEntry, LogKind, LogPage, Phase } from '@botc/contracts';
import * as api from '../api';
import { Badge } from '../components/ui/Badge';
import { EmptyState } from '../components/ui/EmptyState';
import { PHASE_LABEL, channelToneOf, LOG_COPY } from '../lib/copy';
import { timeOf } from '../lib/format';

const PAGE_SIZE = 50;

/** 轮询节奏集中在这里（方案 §2.18.6：10 秒）；后台退避 30 秒不做（R1）。 */
const POLL_MS = 10_000;

const KIND_TABS: Array<{ key: LogKind; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'chat', label: '发言' },
  { key: 'system', label: '系统' },
  { key: 'action', label: '行动' },
  { key: 'mine', label: '与我有关' },
];

const CHANNEL_LABEL: Record<string, string> = {
  public: '公聊',
  'st-announce': '说书人公告',
  evil: '邪恶夜聊',
  spectator: '旁观频道',
};

interface Filters {
  kind: LogKind;
  day: number | null;
  channel: string | null;
}

interface Props {
  /** 房间码或对局 id：`/g/:roomCode/log` 深链时只有房间码。 */
  roomKey: string;
  /** 从房内进入时保留快照；深链打开时为 null。 */
  inRoom: boolean;
  onBack: () => void;
}

function channelLabel(channel: string, viewerSeat: number | null): string {
  if (CHANNEL_LABEL[channel]) return CHANNEL_LABEL[channel];
  if (channel.startsWith('dm:st:')) return '与说书人私聊';
  if (channel.startsWith('dm:')) {
    const seats = channel
      .slice(3)
      .split(':')
      .flatMap((part) => (part === 'st' ? [] : [Number(part)]));
    const other = viewerSeat === null ? null : seats.find((seat) => seat !== viewerSeat);
    return other ? `玩家私聊 · ${other} 号` : '玩家私聊';
  }
  return channel;
}

function encodeCursor(entry: Pick<LogEntry, 'ts' | 'id'>): string {
  return btoa(`${entry.ts}:${entry.id}`);
}

function readFilters(): Filters {
  const params = new URLSearchParams(location.search);
  const kind = params.get('kind');
  const day = Number(params.get('day'));
  const channel = params.get('channel');
  return {
    kind: KIND_TABS.some((tab) => tab.key === kind) ? (kind as LogKind) : 'all',
    day: Number.isInteger(day) && day > 0 ? day : null,
    channel: channel && channel.length > 0 ? channel : null,
  };
}

interface DayGroup {
  day: number;
  start: string;
  end: string;
  groups: Array<{ phase: Phase; items: LogEntry[] }>;
}

/** 按天 + 阶段分组（入参为时间正序）。 */
function groupEntries(entries: LogEntry[]): DayGroup[] {
  const days: DayGroup[] = [];
  for (const entry of entries) {
    let day = days[days.length - 1];
    if (!day || day.day !== entry.day) {
      day = { day: entry.day, start: timeOf(entry.ts), end: timeOf(entry.ts), groups: [] };
      days.push(day);
    }
    day.end = timeOf(entry.ts);
    let group = day.groups[day.groups.length - 1];
    if (!group || group.phase !== entry.phase) {
      group = { phase: entry.phase, items: [] };
      day.groups.push(group);
    }
    group.items.push(entry);
  }
  return days;
}

/**
 * 对局日志（§2.18 / D37 / D38）。只读回看：不实时插入，顶部只提示"有 N 条新记录"；
 * 首屏取最新一页并滚到底，向上用 keyset 加载更早。
 */
export function Log({ roomKey, inRoom, onBack }: Props) {
  const [filters, setFilters] = useState<Filters>(readFilters);
  const [page, setPage] = useState<LogPage | null>(null);
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [more, setMore] = useState<'idle' | 'busy' | 'error' | 'done'>('idle');
  const [newCount, setNewCount] = useState(0);
  const [offline, setOffline] = useState(!navigator.onLine);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollToBottom = useRef(true);
  const newest = useRef<LogEntry | null>(null);

  const query = useMemo(
    () => ({
      kind: filters.kind,
      day: filters.day ?? undefined,
      channel: filters.channel ?? undefined,
      limit: PAGE_SIZE,
    }),
    [filters],
  );

  const loadFirst = useCallback(async () => {
    setStatus('loading');
    setMore('idle');
    setNewCount(0);
    scrollToBottom.current = true;
    const result = await api.getLog(roomKey, query);
    if (!result.ok) {
      setStatus('error');
      setOffline(navigator.onLine === false);
      return;
    }
    setPage(result);
    setEntries([...result.entries].reverse());
    setCursor(result.nextCursor);
    setStatus('ready');
  }, [roomKey, query]);

  useEffect(() => {
    void loadFirst();
  }, [loadFirst]);

  // 筛选是视图操作：写进 URL，前进后退可复现，不影响对局。
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (filters.kind === 'all') params.delete('kind');
    else params.set('kind', filters.kind);
    if (filters.day === null) params.delete('day');
    else params.set('day', String(filters.day));
    if (filters.channel === null) params.delete('channel');
    else params.set('channel', filters.channel);
    const search = params.toString();
    history.replaceState(history.state, '', `${location.pathname}${search ? `?${search}` : ''}`);
  }, [filters]);

  useEffect(() => {
    if (status !== 'ready' || !scrollToBottom.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
    scrollToBottom.current = false;
  }, [status, entries]);

  useEffect(() => {
    newest.current = entries.length > 0 ? entries[entries.length - 1]! : null;
  }, [entries]);

  /** D38：页面停留时 30s 查一次计数；隐藏时暂停，重新可见立即查一次。 */
  useEffect(() => {
    if (status !== 'ready') return;
    let cancelled = false;
    const tick = async () => {
      const latest = newest.current;
      if (!latest || document.hidden) return;
      const result = await api.getLog(roomKey, {
        ...query,
        since: encodeCursor(latest),
        limit: 1,
      });
      if (!cancelled && result.ok) {
        setNewCount(result.newCount ?? 0);
        setOffline(false);
      }
    };
    const timer = window.setInterval(() => void tick(), POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [status, roomKey, query]);

  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  /**
   * "查看最新"：重拉第一页并合并进已加载的旧页（不清空），滚动到底。
   * 与轮询一致：列表只在用户点击时变化。
   */
  const refreshLatest = async () => {
    const result = await api.getLog(roomKey, query);
    if (!result.ok) {
      setOffline(navigator.onLine === false);
      return;
    }
    const incoming = [...result.entries].reverse();
    const seen = new Set(incoming.map((entry) => entry.id));
    setPage(result);
    setEntries((current) =>
      [...current.filter((entry) => !seen.has(entry.id)), ...incoming].sort((a, b) =>
        a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      ),
    );
    setNewCount(0);
    setStatus('ready');
    scrollToBottom.current = true;
  };

  const loadEarlier = async () => {
    if (!cursor || more === 'busy') return;
    setMore('busy');
    const result = await api.getLog(roomKey, { ...query, cursor });
    if (!result.ok) {
      setMore('error');
      return;
    }
    const element = scrollRef.current;
    const before = element?.scrollHeight ?? 0;
    setEntries((current) => [...[...result.entries].reverse(), ...current]);
    setCursor(result.nextCursor);
    setMore(result.nextCursor ? 'idle' : 'done');
    requestAnimationFrame(() => {
      const node = scrollRef.current;
      if (node) node.scrollTop += node.scrollHeight - before;
    });
  };

  const viewer = page?.viewer ?? null;
  const viewerSeat = viewer?.seat ?? null;
  const isSt = viewer?.kind === 'storyteller';
  const seatName = (seat: number | undefined): string => {
    if (seat === undefined) return '';
    const found = page?.seats.find((item) => item.seat === seat);
    return `${seat} 号${found?.nickname ? ` ${found.nickname}` : ''}`;
  };

  const days = groupEntries(entries);
  const filtered = filters.kind !== 'all' || filters.day !== null || filters.channel !== null;
  const dayOptions = [...new Set(entries.map((entry) => entry.day))].sort((a, b) => b - a);
  const channelOptions = [
    ...new Set(entries.flatMap((entry) => (entry.channel ? [entry.channel] : []))),
  ];
  const total = entries.length;

  const loadMoreRow =
    more === 'error' ? (
      <div className="log-loadmore">
        <span className="log-hint log-hint-danger">{LOG_COPY.loadError}</span>
        <button type="button" className="btn btn-sm" onClick={() => void loadEarlier()}>
          重试
        </button>
      </div>
    ) : more === 'done' ? (
      <div className="log-loadmore">
        <span className="log-hint">{LOG_COPY.loadedAll(total)}</span>
      </div>
    ) : cursor === null ? (
      <div className="log-loadmore">
        <span className="log-hint">
          {filtered ? LOG_COPY.noEarlierFiltered : LOG_COPY.loadedAll(total)}
        </span>
      </div>
    ) : (
      <div className="log-loadmore">
        <button
          type="button"
          className="btn btn-sm"
          data-testid="log-load-earlier"
          disabled={more === 'busy' || offline}
          onClick={() => void loadEarlier()}
        >
          {more === 'busy' ? '加载中…' : LOG_COPY.loadEarlier}
        </button>
      </div>
    );

  const body =
    status === 'loading' ? (
      <div className="log-inner">
        {Array.from({ length: 8 }, (_, index) => (
          <div className="log-skel" key={index}>
            <span className="skeleton" />
            <div>
              <span className="skeleton" />
              <span className="skeleton" />
            </div>
          </div>
        ))}
      </div>
    ) : status === 'error' ? (
      <div className="log-inner log-error-card" data-testid="log-forbidden">
        <EmptyState
          title={LOG_COPY.forbiddenTitle}
          hint={LOG_COPY.forbiddenHint}
          action={
            <button type="button" className="btn btn-sm" onClick={onBack}>
              {inRoom ? '返回对局' : '返回游戏大厅'}
            </button>
          }
        />
      </div>
    ) : entries.length === 0 ? (
      <div className="log-inner" data-testid="log-empty">
        <EmptyState
          title={filtered ? LOG_COPY.filterEmpty : LOG_COPY.emptyTitle}
          hint={filtered ? LOG_COPY.emptyHint : LOG_COPY.emptyHintEmpty}
          action={
            filtered ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFilters({ kind: 'all', day: null, channel: null })}
              >
                清除筛选
              </button>
            ) : undefined
          }
        />
      </div>
    ) : (
      <div className="log-inner">
        {loadMoreRow}
        {days.map((day) => (
          <section className="log-day" key={day.day}>
            <h2 className="log-day-h">
              {day.day === 0 ? '开局前' : `第 ${day.day} 天`}
              <span>
                {day.start}
                {day.end !== day.start ? `–${day.end}` : ''}
              </span>
            </h2>
            {day.groups.map((group) => (
              <section className="log-group" key={group.phase}>
                <h3 className="log-group-h">
                  <b>{PHASE_LABEL[group.phase]}</b>
                  <span>{group.items.length} 条</span>
                </h3>
                <ol className="log-list">
                  {group.items.map((entry) => (
                    <li
                      className={`log-item is-${entry.kind}${entry.mine ? ' is-mine' : ''}`}
                      data-testid="log-entry"
                      data-channel={entry.channel ?? ''}
                      key={entry.id}
                    >
                      <time className="log-time">{timeOf(entry.ts)}</time>
                      <i
                        className={`log-dot tone-${channelToneOf(entry.channel ?? '')}`}
                        aria-hidden="true"
                      />
                      <div className="log-body">
                        <div className="log-meta">
                          {entry.actorSeat !== undefined ? (
                            <b>{seatName(entry.actorSeat)}</b>
                          ) : null}
                          {entry.channel ? (
                            <span className="log-chan">
                              {channelLabel(entry.channel, viewerSeat)}
                            </span>
                          ) : entry.kind === 'action' ? (
                            <span className="log-chan">行动</span>
                          ) : null}
                          {isSt && entry.kind === 'action' ? (
                            <Badge tone="info" testId="log-identity">
                              身份
                            </Badge>
                          ) : null}
                          {entry.mine && filters.kind !== 'mine' ? (
                            <span className="log-mine">与我有关</span>
                          ) : null}
                        </div>
                        <p className="log-text">{entry.text}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </section>
        ))}
      </div>
    );

  return (
    <div className="shell log-shell" data-testid="log-page">
      <header className="topbar log-topbar">
        <button
          type="button"
          className="btn btn-ghost btn-sm log-back"
          data-testid="log-back"
          aria-label={inRoom ? '返回对局' : '返回游戏大厅'}
          onClick={onBack}
        >
          ← <span className="log-back-text">{inRoom ? '返回' : '大厅'}</span>
        </button>
        <h1 className="log-title">对局日志</h1>
        <span className="log-room">{page ? `${page.roomCode} · ${page.scriptName}` : ''}</span>
        <Badge tone="neutral">只读</Badge>
        <span className="log-scope-badge">
          <Badge tone={isSt ? 'info' : 'accent'}>
            {isSt ? '说书人 · 全量' : viewerSeat !== null ? `玩家 ${viewerSeat} 号` : '旁观'}
          </Badge>
        </span>
        <span className="spacer" />
        <span className={`connection connection-${offline ? 'offline' : 'online'}`}>
          <span className="dot" aria-hidden="true" />
          {offline ? '已断线' : '已连接'}
        </span>
      </header>

      <div className="log-scope">
        <span className="log-scope-icon" aria-hidden="true">
          ▤
        </span>
        <div>
          <p>{isSt ? LOG_COPY.scopeSt : LOG_COPY.scopePlayer}</p>
          <p className="log-hint">{LOG_COPY.retention}</p>
        </div>
        <span className="log-scope-badge">
          <Badge tone="neutral">文本摘要</Badge>
        </span>
      </div>

      {newCount > 0 && status === 'ready' ? (
        <div className="log-newbar" data-testid="log-new-bar">
          <i className="log-newdot" aria-hidden="true" />
          <b>有 {newCount >= 99 ? '99+' : newCount} 条新记录</b>
          <span className="log-hint log-newhint">日志不自动插入，点击才刷新</span>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm"
            data-testid="log-view-latest"
            disabled={offline}
            onClick={() => void refreshLatest()}
          >
            查看最新
          </button>
        </div>
      ) : null}
      {offline ? <div className="log-offline">{LOG_COPY.offline}</div> : null}

      <div className="log-filters">
        <div className="log-tabs" role="tablist" aria-label="记录类型">
          {KIND_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              className={`log-tab ${filters.kind === tab.key ? 'is-active' : ''}`}
              data-testid={`log-kind-${tab.key}`}
              aria-selected={filters.kind === tab.key}
              onClick={() => setFilters((current) => ({ ...current, kind: tab.key }))}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="log-selects">
          <label className="log-select-wrap">
            <span>天</span>
            <select
              className="input log-select"
              aria-label="按天筛选"
              value={filters.day === null ? 'all' : String(filters.day)}
              onChange={(event) =>
                setFilters((current) => ({
                  ...current,
                  day: event.target.value === 'all' ? null : Number(event.target.value),
                }))
              }
            >
              <option value="all">全部天数</option>
              {dayOptions.map((day) => (
                <option key={day} value={day}>
                  第 {day} 天
                </option>
              ))}
            </select>
          </label>
          <label className="log-select-wrap">
            <span>频道</span>
            <select
              className="input log-select"
              aria-label="按频道筛选"
              value={filters.channel ?? 'all'}
              onChange={(event) =>
                setFilters((current) => ({
                  ...current,
                  channel: event.target.value === 'all' ? null : event.target.value,
                }))
              }
            >
              <option value="all">全部频道</option>
              {channelOptions.map((channel) => (
                <option key={channel} value={channel}>
                  {channelLabel(channel, viewerSeat)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="log-scroll" ref={scrollRef}>
        {body}
      </div>
    </div>
  );
}
