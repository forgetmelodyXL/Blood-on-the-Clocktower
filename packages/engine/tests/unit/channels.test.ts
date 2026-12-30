import { PHASES, type GameTruth } from '@botc/contracts';
import { describe, expect, it } from 'vitest';
import { planChannels } from '../../src';
import { lobbyWithPlayers, viewOf } from '../helpers';

function channelFixture(): GameTruth {
  const state = lobbyWithPlayers(5);
  state.seats[2]!.alignment = 'evil';
  state.whispers = [
    {
      id: 'w-1',
      a: 3,
      b: 4,
      startedAt: 100,
      closedAt: null,
      closedBy: null,
    },
    {
      id: 'w-0',
      a: 1,
      b: 2,
      startedAt: 50,
      closedAt: 60,
      closedBy: 'phase',
    },
  ];
  state.day = 2;
  state.phase = 'day';
  return state;
}

describe('planChannels', () => {
  it('全阶段快照（说书人 / 玩家 / 旁观）', () => {
    const state = channelFixture();
    const result: Record<string, unknown> = {};
    for (const phase of PHASES) {
      state.phase = phase;
      result[`${phase}:st`] = planChannels(state, 0, 'st');
      result[`${phase}:player1`] = planChannels(state, 1, 'player');
      result[`${phase}:player3`] = planChannels(state, 3, 'player');
      result[`${phase}:spectator`] = planChannels(state, 0, 'spectator');
    }
    expect(result).toMatchSnapshot();
  });

  it('私聊占线不影响公聊可写性（D39）', () => {
    const state = channelFixture();
    const publicOf = (plan: ReturnType<typeof planChannels>) =>
      plan.text.find((item) => item.channel.kind === 'group' && item.channel.id === 'public');

    for (const phase of PHASES) {
      state.phase = phase;
      const withWhisper = planChannels(state, 3, 'player');
      const stWithWhisper = planChannels(state, 0, 'st');
      const saved = state.whispers;
      state.whispers = [];
      const withoutWhisper = planChannels(state, 3, 'player');
      const stWithoutWhisper = planChannels(state, 0, 'st');
      state.whispers = saved;

      // 占线只增加定向频道，公共频道的可写性与锁定原因完全一致。
      expect(publicOf(withWhisper)).toEqual(publicOf(withoutWhisper));
      expect(publicOf(stWithWhisper)).toEqual(publicOf(stWithoutWhisper));
      // `canOpenWhisper` 只表达阶段，不表达占线。
      expect(withWhisper.canOpenWhisper).toBe(withoutWhisper.canOpenWhisper);
      if (phase === 'day' || phase === 'nomination') expect(withWhisper.canOpenWhisper).toBe(true);
    }
  });

  it('私聊进行中与说书人私聊只读，退出后恢复（§17.3）', () => {
    const state = channelFixture();
    const dmTo = (plan: ReturnType<typeof planChannels>, seat: number) =>
      plan.text.find(
        (item) =>
          item.channel.kind === 'dm' &&
          item.channel.a.kind === 'st' &&
          item.channel.b.kind === 'seat' &&
          item.channel.b.index === seat,
      );
    const publicOf = (plan: ReturnType<typeof planChannels>) =>
      plan.text.find((item) => item.channel.kind === 'group' && item.channel.id === 'public');

    // 3 号正在与 4 号私聊：DM 频道仍可读（频道保留），但不可写；公聊不受影响。
    const busy = planChannels(state, 3, 'player');
    expect(dmTo(busy, 3)?.canWrite).toBe(false);
    expect(publicOf(busy)?.canWrite).toBe(true);
    // 未占线的玩家与说书人（多槽）都不受影响。
    expect(dmTo(planChannels(state, 1, 'player'), 1)?.canWrite).toBe(true);
    expect(dmTo(planChannels(state, 0, 'st'), 3)?.canWrite).toBe(true);

    state.whispers = state.whispers.filter((whisper) => whisper.id !== 'w-1');
    expect(dmTo(planChannels(state, 3, 'player'), 3)?.canWrite).toBe(true);
  });

  it('投影里的公聊频道同样不读取私聊状态（D39）', () => {
    const state = channelFixture();
    const publicView = (seat: number) =>
      viewOf(state, { kind: 'player', seat }).channels.find((item) => item.id === 'public');
    const before = publicView(3);
    for (const phase of PHASES) {
      state.phase = phase;
      expect(publicView(3)).toEqual(publicView(1));
    }
    state.whispers = [];
    state.phase = 'day';
    expect(publicView(3)).toEqual(before);
  });

  it('全阶段 voice 恒为 null（M7 扩展点）', () => {
    const state = channelFixture();
    for (const phase of PHASES) {
      state.phase = phase;
      for (const viewer of [
        [0, 'st'],
        [1, 'player'],
        [0, 'spectator'],
      ] as const) {
        expect(planChannels(state, viewer[0], viewer[1]).voice).toBeNull();
      }
    }
  });

  it('alive 不参与频道判定（死亡不改通讯权限）', () => {
    const state = channelFixture();
    for (const phase of PHASES) {
      state.phase = phase;
      const before = JSON.stringify([
        planChannels(state, 1, 'player'),
        planChannels(state, 3, 'player'),
        planChannels(state, 5, 'player'),
      ]);
      for (const seat of state.seats) seat.alive = false;
      const after = JSON.stringify([
        planChannels(state, 1, 'player'),
        planChannels(state, 3, 'player'),
        planChannels(state, 5, 'player'),
      ]);
      expect(after).toBe(before);
      for (const seat of state.seats) seat.alive = true;
    }
  });

  it('夜间公共频道按设置只读', () => {
    const state = channelFixture();
    state.phase = 'night';
    const locked = planChannels(state, 1, 'player');
    const publicLocked = locked.text.find(
      (item) => item.channel.kind === 'group' && item.channel.id === 'public',
    );
    expect(publicLocked?.canWrite).toBe(false);

    state.settings.publicChatLockedAtNight = false;
    const unlocked = planChannels(state, 1, 'player');
    const publicUnlocked = unlocked.text.find(
      (item) => item.channel.kind === 'group' && item.channel.id === 'public',
    );
    expect(publicUnlocked?.canWrite).toBe(true);
  });

  it('邪恶频道只在夜晚对邪恶阵营开放', () => {
    const state = channelFixture();
    state.phase = 'day';
    const dayPlan = planChannels(state, 3, 'player');
    expect(
      dayPlan.text.some((item) => item.channel.kind === 'group' && item.channel.id === 'evil'),
    ).toBe(false);
    state.phase = 'night';
    const nightPlan = planChannels(state, 3, 'player');
    expect(
      nightPlan.text.some((item) => item.channel.kind === 'group' && item.channel.id === 'evil'),
    ).toBe(true);
    const goodPlan = planChannels(state, 1, 'player');
    expect(
      goodPlan.text.some((item) => item.channel.kind === 'group' && item.channel.id === 'evil'),
    ).toBe(false);
  });

  it('进行中的耳语给双方定向频道，结束后移除', () => {
    const state = channelFixture();
    const plan = planChannels(state, 3, 'player');
    expect(
      plan.text.some(
        (item) =>
          item.channel.kind === 'dm' &&
          item.channel.a.kind === 'seat' &&
          item.channel.a.index === 3 &&
          item.channel.b.kind === 'seat' &&
          item.channel.b.index === 4,
      ),
    ).toBe(true);
    expect(planChannels(state, 5, 'player').text.length).toBeLessThan(plan.text.length + 1);
    state.whispers[0]!.closedAt = 200;
    const after = planChannels(state, 3, 'player');
    expect(after.text.some((item) => item.channel.kind === 'dm')).toBe(true); // 仍保留 dm:st:3
    expect(
      after.text.some(
        (item) =>
          item.channel.kind === 'dm' &&
          item.channel.b.kind === 'seat' &&
          item.channel.b.index === 4,
      ),
    ).toBe(false);
  });

  it('等待厅公共频道对玩家 / 说书人 / 旁观者都可读可写', () => {
    const state = channelFixture();
    state.phase = 'lobby';
    const publicOf = (seat: number, kind: 'player' | 'st' | 'spectator') =>
      planChannels(state, seat, kind).text.find(
        (item) => item.channel.kind === 'group' && item.channel.id === 'public',
      );
    for (const [seat, kind] of [
      [1, 'player'],
      [0, 'st'],
      [0, 'spectator'],
    ] as const) {
      expect(publicOf(seat, kind)?.canWrite).toBe(true);
    }
    // 旁观者始终没有耳语能力。
    state.phase = 'day';
    expect(planChannels(state, 0, 'spectator').canOpenWhisper).toBe(false);
  });

  it('对局中旁观者对公共频道只读（按阶段判定，不是全局开关）', () => {
    const state = channelFixture();
    const publicOf = (phase: GameTruth['phase']) => {
      state.phase = phase;
      return planChannels(state, 0, 'spectator').text.find(
        (item) => item.channel.kind === 'group' && item.channel.id === 'public',
      );
    };
    expect(publicOf('lobby')?.canWrite).toBe(true);
    expect(publicOf('day')?.canWrite).toBe(false);
    expect(publicOf('night')?.canWrite).toBe(false);
  });
});
