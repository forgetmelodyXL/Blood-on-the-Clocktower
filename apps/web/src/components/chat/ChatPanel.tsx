import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, GameView } from '@botc/contracts';
import * as api from '../../api';
import { COPY, channelToneOf } from '../../lib/copy';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { ChannelTabs } from './ChannelTabs';
import { Composer } from './Composer';
import { MessageRow } from './MessageRow';

interface Props {
  gameId: string;
  view: GameView;
  liveMessages: ChatMessage[];
  offline: boolean;
  onSend: (channelId: string, text: string) => Promise<{ ok: boolean; code?: string }>;
}

const PAGE_SIZE = 30;
type Failed = ChatMessage & { failed: true };

/**
 * 频道面板只做编排：频道集合、写权限、锁定原因全部来自服务端投影，
 * 客户端不解析频道语义，也不自行判断权限（§5.3）。
 */
export function ChatPanel({ gameId, view, liveMessages, offline, onSend }: Props) {
  const channels = view.channels;
  /** 公共频道清空时间点（发牌时写入）：早于它的消息不再渲染，与服务端历史截断同源。 */
  const clearedAt = view.chatClearedAt;
  const [activeId, setActiveId] = useState('');
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Failed[]>([]);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [rateLimited, setRateLimited] = useState(false);

  const active = channels.find((channel) => channel.id === activeId) ?? channels[0] ?? null;
  const activeChannelId = active?.id ?? '';
  const activeRef = useRef(activeChannelId);
  activeRef.current = activeChannelId;
  const seenRef = useRef(new Set<string>());
  const anchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (channels.length === 0) {
      setActiveId('');
      return;
    }
    if (activeId !== '' && !channels.some((channel) => channel.id === activeId)) setActiveId('');
  }, [channels, activeId]);

  const load = useCallback(
    async (channelId: string, before?: { at: number; id: string }) => {
      if (!channelId) return;
      setLoading(true);
      const result = await api.getChats(gameId, channelId, before, PAGE_SIZE);
      setLoading(false);
      if (!result.ok) {
        setError(result.error?.message ?? '历史加载失败');
        return;
      }
      setError(null);
      setHasMore(result.hasMore);
      setHistory((current) => (before ? [...result.messages, ...current] : result.messages));
    },
    [gameId],
  );

  useEffect(() => {
    setHistory([]);
    setHasMore(false);
    setUnread((current) => ({ ...current, [activeChannelId]: 0 }));
    if (activeChannelId) void load(activeChannelId);
  }, [activeChannelId, clearedAt, load]);

  useEffect(() => {
    for (const message of liveMessages) {
      if (seenRef.current.has(message.id)) continue;
      seenRef.current.add(message.id);
      if (message.channel === activeRef.current) continue;
      setUnread((current) => ({
        ...current,
        [message.channel]: (current[message.channel] ?? 0) + 1,
      }));
    }
  }, [liveMessages]);

  const messages = useMemo(() => {
    const seen = new Map<string, ChatMessage>();
    for (const message of history) seen.set(message.id, message);
    for (const message of liveMessages) {
      if (message.channel === activeChannelId) seen.set(message.id, message);
    }
    return [...seen.values()]
      .filter(
        (message) => message.channel !== 'public' || clearedAt === null || message.at >= clearedAt,
      )
      .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  }, [history, liveMessages, activeChannelId, clearedAt]);

  const failures = failed.filter((message) => message.channel === activeChannelId);
  useEffect(() => {
    anchorRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, failures.length, activeChannelId]);

  const seats = new Map(view.seats.map((seat) => [seat.index, seat]));
  const draft = drafts[activeChannelId] ?? '';
  const ownWhisper = view.me.whisperId
    ? view.whispers.find((whisper) => whisper.id === view.me.whisperId)
    : undefined;
  const whisperPeer =
    ownWhisper && view.me.seat !== null
      ? ownWhisper.a === view.me.seat
        ? ownWhisper.b
        : ownWhisper.a
      : null;
  const lockedReason =
    active === null
      ? COPY.composerDisabled
      : !active.canWrite
        ? active.lockedReason === 'night'
          ? COPY.composerNight
          : active.lockedReason === 'whisper' && whisperPeer !== null
            ? COPY.composerWhisperBusy(whisperPeer)
            : COPY.composerDisabled
        : null;

  const deliver = async (channelId: string, text: string) => {
    const result = await onSend(channelId, text);
    if (result.ok) {
      setRateLimited(false);
      return true;
    }
    if (result.code === 'RATE_LIMITED') setRateLimited(true);
    return false;
  };

  const send = async () => {
    if (!active) return;
    const text = draft.trim();
    if (!text || lockedReason || offline) return;
    const channelId = active.id;
    setDrafts((current) => ({ ...current, [channelId]: '' }));
    const ok = await deliver(channelId, text);
    if (!ok) {
      setFailed((current) => [
        ...current,
        {
          id: `failed-${Date.now()}-${current.length}`,
          channel: channelId,
          senderSeat: view.me.seat,
          text,
          at: Date.now(),
          failed: true,
        },
      ]);
    }
  };

  const retry = async (message: Failed) => {
    const ok = await deliver(message.channel, message.text);
    if (ok) setFailed((current) => current.filter((item) => item.id !== message.id));
  };

  const tone = active ? channelToneOf(active.id) : 'public';

  return (
    <section className="chat" data-testid="chat">
      <ChannelTabs
        channels={channels}
        activeId={activeChannelId}
        unread={unread}
        onSelect={(id) => setActiveId(id)}
      />

      <div className="chat-scroll">
        {hasMore ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm chat-more"
            data-testid="chat-more"
            disabled={loading || !active}
            onClick={() => {
              const first = messages[0];
              if (active && first) void load(active.id, { at: first.at, id: first.id });
            }}
          >
            加载更早消息
          </button>
        ) : null}

        {loading && messages.length === 0 ? (
          <Skeleton variant="message" count={3} />
        ) : messages.length === 0 && failures.length === 0 ? (
          <EmptyState
            testId="chat-empty"
            title={COPY.chatEmpty}
            hint={COPY.chatEmptyHint[tone] ?? ''}
          />
        ) : null}

        <ul className="chat-log" data-testid="chat-messages">
          {messages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              seat={message.senderSeat === null ? undefined : seats.get(message.senderSeat)}
              announce={active ? channelToneOf(active.id) === 'announce' : false}
            />
          ))}
          {failures.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              seat={message.senderSeat === null ? undefined : seats.get(message.senderSeat)}
              onRetry={() => void retry(message)}
            />
          ))}
        </ul>
        <div ref={anchorRef} />
      </div>

      {error ? <p className="inline-error">{error}</p> : null}

      <Composer
        value={draft}
        disabledReason={lockedReason}
        offline={offline}
        rateLimited={rateLimited}
        onChange={(value) => setDrafts((current) => ({ ...current, [activeChannelId]: value }))}
        onSend={() => void send()}
      />
    </section>
  );
}
