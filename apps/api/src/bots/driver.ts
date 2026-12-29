import { createHash, randomUUID } from 'node:crypto';
import { project } from '@botc/engine';
import type { GameTruth } from '@botc/contracts';
import type { GameStore } from '../gameStore';

/**
 * 测试机器人驱动（§2.16.3）。
 *
 * 不可妥协的约束：机器人只走**同一条命令通路**（`GameStore.execute`），
 * 输入只有玩家视角投影（`project(truth, botSeat)`），不读 GameTruth 的隐藏字段、
 * 不直改状态、不建 Socket 连接。
 *
 * 行为范围刻意保持最小：只做"让流程可达"的三件事——认领角色、按 seed 投票、
 * 夜间不替说书人做裁定（引擎本身也没有玩家夜间命令）。
 */

const ACKED = new Set<string>();

/** 确定性随机：同一 (salt, seq, seat) 永远得到同一个数，便于 CI 复现整局。 */
export function botRandom(salt: string, seq: number, seat: number): number {
  const digest = createHash('sha256').update(`${salt}:${seq}:${seat}`).digest();
  return digest.readUInt32BE(0) / 0xffffffff;
}

export type BotDecision =
  | { type: 'role.ack'; payload: Record<string, never> }
  | { type: 'vote.cast'; payload: { kind: 'for' | 'against' } };

export interface BotDecisionInput {
  /** 玩家视角投影（不是 GameTruth）。 */
  canAct: { vote: boolean };
  hasShownRole: boolean;
  /** 该机器人是否还没认领过角色。 */
  ackPending: boolean;
  phase: GameTruth['phase'];
  alive: boolean;
  useGhostVote: boolean;
  random: number;
}

export function decideBotCommand(input: BotDecisionInput): BotDecision | null {
  // 发牌后任何阶段都可以认领角色（引擎只要求非 ended），先做这一件最基础的事。
  if (input.ackPending && input.hasShownRole && input.phase !== 'ended') {
    return { type: 'role.ack', payload: {} };
  }
  if (input.phase === 'voting' && input.canAct.vote) {
    if (!input.alive && !input.useGhostVote) return null;
    // 约 62% 赞成：足以让提名通过，又不会让每局都一边倒。
    return { type: 'vote.cast', payload: { kind: input.random < 0.62 ? 'for' : 'against' } };
  }
  return null;
}

export interface BotDriverOptions {
  store: GameStore;
  enabled: boolean;
  /** 进入新阶段后的延迟（毫秒）；`BOT_LATENCY=0` 用于测试。 */
  latencyMs: number;
  /** 决定性与复现用的盐；测试里固定，生产用 gameId。 */
  salt: (gameId: string) => string;
  /** 默认不消耗亡灵票（D17 的票权要按真人局验证）。 */
  useGhostVote: boolean;
  log?: (message: string, error?: unknown) => void;
}

export class BotDriver {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly acting = new Set<string>();

  constructor(private readonly options: BotDriverOptions) {}

  /** 每次提交后调用；同一对局合并为一次 tick，避免每个事件各跑一遍。 */
  schedule(gameId: string): void {
    if (!this.options.enabled) return;
    if (this.timers.has(gameId)) return;
    const timer = setTimeout(() => {
      this.timers.delete(gameId);
      void this.run(gameId);
    }, this.options.latencyMs);
    timer.unref?.();
    this.timers.set(gameId, timer);
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private async run(gameId: string): Promise<void> {
    if (this.acting.has(gameId)) return;
    this.acting.add(gameId);
    try {
      for (;;) {
        const command = this.nextCommand(gameId);
        if (!command) break;
        const result = await this.options.store.execute(gameId, command.user, {
          id: randomUUID(),
          type: command.body.type,
          payload: command.body.payload,
        });
        if (!result.ok) {
          this.options.log?.(`机器人命令被拒：${result.error.code} ${result.error.message}`);
          break;
        }
        // 提交会触发 broadcast → schedule，下一次 tick 继续；这里继续循环即可。
      }
    } catch (error) {
      this.options.log?.('机器人驱动异常', error);
    } finally {
      this.acting.delete(gameId);
    }
  }

  private nextCommand(
    gameId: string,
  ): { user: { userId: string; nickname: string }; body: BotDecision } | null {
    const live = this.options.store.liveSnapshot(gameId);
    if (!live || !live.state.isTest) return null;
    const { state, script } = live;
    const salt = this.options.salt(gameId);

    for (const seat of state.seats) {
      if (!seat.isBot || !seat.userId) continue;
      const key = `${gameId}:${seat.index}`;
      // 只给机器人玩家视角，避免上帝视角污染测试结论。
      const view = project(
        state,
        { kind: 'player', seat: seat.index },
        {
          now: Date.now(),
          script,
          connected: (index) => state.seats.some((item) => item.index === index && item.isBot),
        },
      );
      const decision = decideBotCommand({
        canAct: view.me.canAct,
        hasShownRole: view.me.shownRole !== null,
        ackPending: !ACKED.has(key),
        phase: state.phase,
        alive: view.me.alive,
        useGhostVote: this.options.useGhostVote,
        random: botRandom(salt, state.seq, seat.index),
      });
      if (!decision) continue;
      if (decision.type === 'role.ack') ACKED.add(key);
      return { user: { userId: seat.userId, nickname: seat.nickname ?? '' }, body: decision };
    }
    return null;
  }
}
