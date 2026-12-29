/**
 * 在线状态（presence）。**不落库、不写 `events`**（§2.6）：重连风暴不会污染事件日志，
 * 快照里的 `seats[].connected` 由内存现算，状态变化经 3 秒去抖后走 public 广播。
 */

export type PresencePublisher = (gameId: string, seat: number, connected: boolean) => void;

interface SeatKey {
  gameId: string;
  seat: number;
}

function keyOf(gameId: string, seat: number): string {
  return `${gameId}:${seat}`;
}

export class Presence {
  private readonly sockets = new Map<string, Set<string>>();
  private readonly socketSeat = new Map<string, SeatKey>();
  private readonly lastPublished = new Map<string, boolean>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly publish: PresencePublisher,
    private readonly debounceMs = 3_000,
  ) {}

  isConnected(gameId: string, seat: number): boolean {
    return (this.sockets.get(keyOf(gameId, seat))?.size ?? 0) > 0;
  }

  /** 把连接对齐到某个座位；座位变化（就座 / 换座 / 离座）只记一次差异。 */
  sync(gameId: string, seat: number | null, socketId: string): void {
    const current = this.socketSeat.get(socketId);
    if (seat === null) {
      if (current) this.detach(current, socketId);
      return;
    }
    if (current && current.gameId === gameId && current.seat === seat) return;
    if (current) this.detach(current, socketId);
    const key = keyOf(gameId, seat);
    const set = this.sockets.get(key) ?? new Set<string>();
    set.add(socketId);
    this.sockets.set(key, set);
    this.socketSeat.set(socketId, { gameId, seat });
    this.schedule(gameId, seat);
  }

  /** 连接断开：无论此前在哪个座位都清掉，避免"幽灵在线"。 */
  leave(socketId: string): void {
    const current = this.socketSeat.get(socketId);
    if (current) this.detach(current, socketId);
  }

  /** 关服/测试收尾：清掉待触发的去抖定时器。 */
  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private detach(current: SeatKey, socketId: string): void {
    const key = keyOf(current.gameId, current.seat);
    const set = this.sockets.get(key);
    set?.delete(socketId);
    if (set && set.size === 0) this.sockets.delete(key);
    this.socketSeat.delete(socketId);
    this.schedule(current.gameId, current.seat);
  }

  private schedule(gameId: string, seat: number): void {
    const key = keyOf(gameId, seat);
    if (this.timers.has(key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(key);
      const connected = this.isConnected(gameId, seat);
      if (this.lastPublished.get(key) === connected) return;
      this.lastPublished.set(key, connected);
      this.publish(gameId, seat, connected);
    }, this.debounceMs);
    timer.unref?.();
    this.timers.set(key, timer);
  }
}
