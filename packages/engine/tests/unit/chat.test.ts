import { describe, expect, it } from 'vitest';
import type { GameTruth } from '@botc/contracts';
import { buildReview } from '../../src';
import { chatVisibility, normalizeChatText } from '../../src/chat';
import { act, dealtGame, lobbyWithPlayers, must, testScript, viewOf } from '../helpers';

function toDay(state: GameTruth = dealtGame()): GameTruth {
  let current = state;
  let guard = 0;
  while (current.phase !== 'day') {
    current = must(current, 'st', 'phase.advance');
    guard += 1;
    if (guard > 30) throw new Error('阶段推进死循环');
  }
  return current;
}

function hiddenDay(): GameTruth {
  let state = lobbyWithPlayers();
  state = must(state, 'st', 'game.settings.update', {
    settings: { ...state.settings, whisperVisibility: 'hidden' },
  });
  return toDay(must(state, 'st', 'game.deal'));
}

function chatEvents(state: GameTruth, actor: string, channel: string, text = 'hi') {
  const result = act(state, actor, 'chat.send', { channel, text });
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('发送失败');
  return result;
}

describe('聊天频道与可见性', () => {
  it('公共频道对全员广播，正文压成单行', () => {
    const day = toDay();
    const sent = chatEvents(day, 'p1', 'public', ' 你好\n\n 世界 ');
    const event = sent.events.find((item) => item.type === 'ChatMessageSent');
    expect(event?.visibility).toBe('public');
    expect(event?.payload).toMatchObject({ text: '你好 世界', senderSeat: 1 });
    expect(sent.state.chats.at(-1)).toMatchObject({ text: '你好 世界', channel: 'public' });
  });

  it('说书人公告全员可读、只有说书人可写', () => {
    const day = toDay();
    expect(act(day, 'p1', 'chat.send', { channel: 'st-announce', text: '假公告' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
    const sent = chatEvents(day, 'st', 'st-announce', '天亮了');
    expect(sent.events[0]?.visibility).toBe('public');
    const playerPlan = viewOf(day, { kind: 'player', seat: 1 }).channels;
    const announce = playerPlan.find((channel) => channel.id === 'st-announce');
    expect(announce?.canWrite).toBe(false);
  });

  it('夜晚公共频道对玩家只读，历史仍可读（不踢出频道）', () => {
    const night = dealtGame();
    expect(act(night, 'p1', 'chat.send', { channel: 'public', text: '夜里说话' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
    const view = viewOf(night, { kind: 'player', seat: 1 });
    const publicChannel = view.channels.find((channel) => channel.id === 'public');
    expect(publicChannel).toMatchObject({ canWrite: false, lockedReason: 'night' });
    // 说书人不受锁定影响。
    expect(act(night, 'st', 'chat.send', { channel: 'public', text: '旁白' }).ok).toBe(true);
  });

  it('私聊进行中：与说书人私聊只读，公聊仍可写（§17.3）', () => {
    const day = toDay();
    day.whispers = [{ id: 'w-busy', a: 1, b: 2, startedAt: 100, closedAt: null, closedBy: null }];
    expect(act(day, 'p1', 'chat.send', { channel: 'dm:st:1', text: '私聊中' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
    expect(act(day, 'p1', 'chat.send', { channel: 'public', text: '公聊不受影响' }).ok).toBe(true);

    const view = viewOf(day, { kind: 'player', seat: 1 });
    expect(view.channels.find((channel) => channel.id === 'dm:st:1')).toMatchObject({
      canWrite: false,
      lockedReason: 'whisper',
    });
    expect(view.channels.find((channel) => channel.id === 'public')?.canWrite).toBe(true);

    day.whispers = [];
    expect(act(day, 'p1', 'chat.send', { channel: 'dm:st:1', text: '退出后' }).ok).toBe(true);
  });

  it('死亡不改变频道权限（死者不被踢出）', () => {
    const day = toDay();
    day.seats[0]!.alive = false;
    const view = viewOf(day, { kind: 'player', seat: 1 });
    expect(view.channels.find((channel) => channel.id === 'public')?.canWrite).toBe(true);
    expect(act(day, 'p1', 'chat.send', { channel: 'public', text: '我还能说话' }).ok).toBe(true);
  });

  it('说书人私聊只发给双方 + 说书人，第三方不可写', () => {
    const day = toDay();
    const sent = chatEvents(day, 'p1', 'dm:st:1');
    const event = sent.events.find((item) => item.type === 'ChatMessageSent');
    expect(event?.visibility).toBe('seats:1');
    expect(act(day, 'p2', 'chat.send', { channel: 'dm:st:1', text: '偷看' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });

  it('邪恶密谈只在夜晚对邪恶玩家开放', () => {
    const night = dealtGame();
    const evil = night.seats.find((seat) => seat.alignment === 'evil')!;
    const good = night.seats.find((seat) => seat.alignment === 'good')!;
    const actor = evil.userId!;
    const sent = chatEvents(night, actor, 'evil', '今晚杀谁');
    const event = sent.events.find((item) => item.type === 'ChatMessageSent');
    expect(event?.visibility).toBe(
      `seats:${night.seats
        .filter((seat) => seat.userId !== null && seat.alignment === 'evil')
        .map((seat) => seat.index)
        .join(',')}`,
    );
    expect(act(night, good.userId!, 'chat.send', { channel: 'evil', text: '偷听' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });

  it('旁观者只能写旁观频道', () => {
    const day = toDay();
    const sent = chatEvents(day, 'outsider', 'spectator', '路过');
    expect(sent.events.find((item) => item.type === 'ChatMessageSent')?.visibility).toBe(
      'spectators',
    );
    expect(act(day, 'outsider', 'chat.send', { channel: 'public', text: '插话' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });

  it('空白消息被拒绝', () => {
    const day = toDay();
    expect(normalizeChatText(' \n\t ')).toBe('');
    expect(act(day, 'p1', 'chat.send', { channel: 'public', text: '   ' })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_COMMAND' },
    });
  });
});

describe('等待厅公聊与发牌清空', () => {
  /** 与服务端 SQL / 客户端渲染同源的可见性判定：早于清空标记的 public 消息不可见。 */
  function visiblePublic(state: GameTruth) {
    const clearedAt = state.publicChatClearedAt;
    return state.chats
      .filter((message) => message.channel === 'public')
      .filter((message) => clearedAt === null || message.at >= clearedAt);
  }

  it('玩家 / 说书人 / 旁观者在等待厅都能在公共频道发言', () => {
    const lobby = lobbyWithPlayers();
    for (const [actor, text] of [
      ['p1', '玩家发言'],
      ['st', '说书人发言'],
      ['outsider', '旁观发言'],
    ] as const) {
      const sent = chatEvents(lobby, actor, 'public', text);
      expect(sent.events.find((item) => item.type === 'ChatMessageSent')?.visibility).toBe(
        'public',
      );
      expect(sent.state.chats.at(-1)).toMatchObject({ text, channel: 'public' });
    }
    expect(
      viewOf(lobby, { kind: 'player', seat: 1 }).channels.find((item) => item.id === 'public')
        ?.canWrite,
    ).toBe(true);
    expect(
      viewOf(lobby, { kind: 'st' }).channels.find((item) => item.id === 'public')?.canWrite,
    ).toBe(true);
    expect(
      viewOf(lobby, { kind: 'spectator' }).channels.find((item) => item.id === 'public')?.canWrite,
    ).toBe(true);
  });

  it('发牌清空公聊：等待厅消息不再显示，入局后的新消息仍可见', () => {
    let state = must(
      lobbyWithPlayers(),
      'p1',
      'chat.send',
      { channel: 'public', text: '大厅闲聊' },
      { now: 2_000 },
    );
    const dealt = act(state, 'st', 'game.deal', {}, { now: 5_000 });
    expect(dealt.ok).toBe(true);
    if (!dealt.ok) return;
    state = dealt.state;

    expect(state.publicChatClearedAt).toBe(5_000);
    expect(dealt.events.find((event) => event.type === 'PublicChatCleared')).toMatchObject({
      payload: { clearedAt: 5_000 },
      visibility: 'public',
    });
    expect(viewOf(state, { kind: 'player', seat: 1 }).chatClearedAt).toBe(5_000);
    expect(visiblePublic(state)).toHaveLength(0);
    // 只打标记不删行：复盘/审计仍能看到等待厅记录。
    expect(state.chats.map((message) => message.text)).toContain('大厅闲聊');

    state = must(state, 'st', 'chat.send', { channel: 'public', text: '入夜旁白' }, { now: 6_000 });
    expect(visiblePublic(state).map((message) => message.text)).toEqual(['入夜旁白']);
  });

  it('对局中旁观者仍只读公共频道', () => {
    const day = toDay();
    expect(act(day, 'outsider', 'chat.send', { channel: 'public', text: '插话' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });
});

describe('耳语系统消息与投影', () => {
  it('public 模式开始/结束耳语各写一条系统消息', () => {
    let state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    const accepted = act(state, 'p2', 'whisper.accept', {
      inviteId: state.whisperInvites[0]!.id,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    state = accepted.state;
    const opened = accepted.events.find(
      (event) => event.type === 'ChatMessageSent' && event.payload.system === true,
    );
    expect(opened?.visibility).toBe('public');

    state = must(state, 'st', 'phase.advance');
    state = must(state, 'p1', 'nomination.make', { nominee: 3 });
    const system = state.chats.filter((message) => message.system);
    expect(system.map((message) => message.text)).toEqual([
      '1 号与 2 号开始私聊',
      '1 号与 2 号的私聊结束',
    ]);
  });

  it('hidden 模式不写公共系统消息，第三方看不到关系', () => {
    let state = must(hiddenDay(), 'p1', 'whisper.invite', { seat: 2 });
    const accepted = act(state, 'p2', 'whisper.accept', {
      inviteId: state.whisperInvites[0]!.id,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) return;
    state = accepted.state;
    expect(state.chats.filter((message) => message.system)).toHaveLength(0);
    expect(accepted.events.some((event) => event.type === 'ChatMessageSent')).toBe(false);
    expect(viewOf(state, { kind: 'player', seat: 3 }).whispers).toHaveLength(0);
    expect(viewOf(state, { kind: 'player', seat: 1 }).whispers).toHaveLength(1);
  });

  it('me.invites 对双方可见，第三方为空；进行中的耳语给出 whisperId', () => {
    let state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    const invite = state.whisperInvites[0]!;
    const inviter = viewOf(state, { kind: 'player', seat: 1 }).me;
    const invitee = viewOf(state, { kind: 'player', seat: 2 }).me;
    expect(inviter.invites).toEqual([
      { id: invite.id, fromSeat: 1, toSeat: 2, expiresAt: invite.expiresAt },
    ]);
    expect(invitee.invites).toHaveLength(1);
    expect(viewOf(state, { kind: 'player', seat: 3 }).me.invites).toHaveLength(0);

    state = must(state, 'p2', 'whisper.accept', { inviteId: invite.id });
    const whisperId = state.whispers[0]!.id;
    expect(viewOf(state, { kind: 'player', seat: 1 }).me.whisperId).toBe(whisperId);
    expect(viewOf(state, { kind: 'player', seat: 2 }).me.whisperId).toBe(whisperId);
    expect(viewOf(state, { kind: 'player', seat: 3 }).me.whisperId).toBeNull();
  });

  it('耳语内容走 seats 可见性，第三方收不到', () => {
    let state = must(toDay(), 'p1', 'whisper.invite', { seat: 2 });
    state = must(state, 'p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
    const channel = chatVisibility(state, {
      kind: 'dm',
      a: { kind: 'seat', index: 1 },
      b: { kind: 'seat', index: 2 },
    });
    expect(channel).toBe('seats:1,2');
    const sent = chatEvents(state, 'p1', 'dm:1:2', '悄悄话');
    expect(sent.events.find((item) => item.type === 'ChatMessageSent')?.visibility).toBe(
      'seats:1,2',
    );
    expect(act(state, 'p3', 'chat.send', { channel: 'dm:1:2', text: '偷听' })).toMatchObject({
      ok: false,
      error: { code: 'CHANNEL_CLOSED' },
    });
  });
});

describe('复盘中的聊天正文口径', () => {
  function fixture(hidden: boolean): GameTruth {
    let state = hidden ? hiddenDay() : toDay();
    state = must(state, 'p1', 'chat.send', { channel: 'public', text: '公开消息' });
    state = must(state, 'st', 'chat.send', { channel: 'st-announce', text: '公告' });
    state = must(state, 'p1', 'chat.send', { channel: 'dm:st:1', text: '私下告诉说书人' });
    state = must(state, 'p1', 'whisper.invite', { seat: 2 });
    state = must(state, 'p2', 'whisper.accept', { inviteId: state.whisperInvites[0]!.id });
    return must(state, 'p1', 'chat.send', { channel: 'dm:1:2', text: '耳语内容' });
  }

  it('默认只保留公开与公告正文，私聊/耳语打码', () => {
    const review = buildReview(fixture(false), testScript, [], { reveal: false });
    const visible = review.chat.filter((item) => item.text !== null);
    expect(visible.map((item) => item.text).sort()).toEqual(
      ['公开消息', '公告', '1 号与 2 号开始私聊'].sort(),
    );
    const masked = review.chat.filter((item) => item.masked);
    // 与说书人的私聊即使关系公开也折叠成 `dm`，不暴露"谁私下找过说书人"。
    expect(masked.map((item) => item.channel).sort()).toEqual(['dm', 'dm:1:2']);
    for (const item of masked) {
      expect(item.text).toBeNull();
      expect(item.senderSeat).toBeNull();
    }
  });

  it('hidden 模式下耳语频道折叠为 dm，避免反推关系', () => {
    const review = buildReview(fixture(true), testScript, [], { reveal: false });
    const masked = review.chat.filter((item) => item.masked);
    expect(masked).toHaveLength(2);
    for (const item of masked) expect(item.channel).toBe('dm');
  });

  it('reveal 给全部正文（仅说书人入口由 API 把关）', () => {
    const review = buildReview(fixture(false), testScript, [], { reveal: true });
    expect(review.chat.map((item) => item.text)).toContain('耳语内容');
    expect(review.chat.some((item) => item.masked)).toBe(false);
  });
});
