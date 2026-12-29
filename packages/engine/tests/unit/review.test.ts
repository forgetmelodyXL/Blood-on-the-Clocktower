import { describe, expect, it } from 'vitest';
import { buildReview } from '../../src';
import { advanceUntil, lobbyWithPlayers, runJournal, testScript } from '../helpers';

/** 一局含发牌、公开事件、ST 专属事件与私聊的事件流。 */
function sampleJournal() {
  const dealt = runJournal(lobbyWithPlayers(), [
    ['st', 'game.deal'],
    ['p1', 'role.ack'],
  ]);
  const day = advanceUntil(dealt.state, 'day', dealt.events);
  const rest = runJournal(day.state, [
    ['p1', 'chat.send', { channel: 'public', text: '大家好' }],
    ['p1', 'whisper.invite', { seat: 2 }],
    ['p1', 'nomination.make', { nominee: 2 }],
    ['p1', 'vote.cast', { kind: 'for' }],
    ['p2', 'vote.cast', { kind: 'against' }],
  ]);
  return { state: rest.state, events: [...day.events, ...rest.events] };
}

describe('复盘导出（脱敏）', () => {
  it('默认导出不含真实/所见角色与阵营', () => {
    const journal = sampleJournal();
    const review = buildReview(journal.state, testScript, journal.events, { reveal: false });

    expect(review.reveal).toBe(false);
    expect(review.seats).toHaveLength(5);
    for (const seat of review.seats) {
      expect(Object.keys(seat).sort()).toEqual(['alive', 'ghostVoteUsed', 'index', 'nickname']);
    }
    const json = JSON.stringify(review);
    for (const key of ['trueRole', 'shownRole', 'alignment', 'trueRoleId', 'tokens']) {
      expect(json).not.toContain(`"${key}"`);
    }
  });

  it('非 public 事件只保留"发生过"，公开事件载荷完整', () => {
    const journal = sampleJournal();
    const review = buildReview(journal.state, testScript, journal.events, { reveal: false });

    const assigned = review.entries.filter((entry) => entry.type === 'RoleAssigned');
    expect(assigned.length).toBeGreaterThan(0);
    expect(assigned.every((entry) => entry.masked && Object.keys(entry.payload).length === 0)).toBe(
      true,
    );

    const votes = review.entries.filter((entry) => entry.type === 'VoteCast');
    expect(votes).toHaveLength(2);
    expect(votes.every((entry) => !entry.masked)).toBe(true);
    expect(votes.map((entry) => entry.payload.kind)).toEqual(['for', 'against']);
    expect(votes.map((entry) => entry.actorSeat)).toEqual([1, 2]);

    for (const entry of review.entries) {
      if (entry.visibility !== 'public') {
        expect(entry.masked).toBe(true);
        expect(entry.payload).toEqual({});
      }
    }
  });

  it('说书人 reveal 时给出角色、阵营与完整载荷', () => {
    const journal = sampleJournal();
    const review = buildReview(journal.state, testScript, journal.events, { reveal: true });

    expect(review.reveal).toBe(true);
    expect(review.seats.every((seat) => seat.trueRole !== null)).toBe(true);
    expect(review.seats.every((seat) => seat.alignment !== undefined)).toBe(true);
    const assigned = review.entries.find((entry) => entry.type === 'RoleAssigned');
    expect(assigned?.masked).toBe(false);
    expect(Object.keys(assigned?.payload ?? {})).toEqual(
      expect.arrayContaining(['seat', 'trueRoleId', 'shownRoleId', 'alignment']),
    );
    expect(review.entries.every((entry) => !entry.masked)).toBe(true);
  });

  it('条目按 seq 升序且保留可见性，ST 身份没有座位号', () => {
    const journal = sampleJournal();
    const review = buildReview(journal.state, testScript, journal.events, { reveal: false });
    const seqs = review.entries.map((entry) => entry.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    const deal = review.entries.find((entry) => entry.type === 'RolesDealt');
    expect(deal?.visibility).toBe('public');
    expect(deal?.actorSeat).toBeNull();
    const vote = review.entries.find((entry) => entry.type === 'VoteCast');
    expect(vote?.actorSeat).toBe(1);
  });

  it('等待厅公聊仍完整保留在复盘里（清空只影响投影与历史分页）', () => {
    const lobby = runJournal(lobbyWithPlayers(), [
      ['p1', 'chat.send', { channel: 'public', text: '大厅闲聊' }],
    ]);
    const dealt = runJournal(lobby.state, [['st', 'game.deal']]);
    expect(dealt.state.publicChatClearedAt).not.toBeNull();

    const review = buildReview(dealt.state, testScript, dealt.events, { reveal: false });
    expect(review.chat.map((item) => item.text)).toContain('大厅闲聊');
  });
});
