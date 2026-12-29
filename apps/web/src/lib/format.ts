/** 时间与倒计时：一律用服务端 `serverNow` 校准，不依赖设备时钟。 */

export function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function remainingMs(endsAt: number, offset: number): number {
  return Math.max(0, endsAt - (Date.now() - offset));
}

export function timeOf(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function initialOf(name: string | null): string {
  return name ? [...name][0]! : '·';
}

export function seatLabel(seat: number | null): string {
  return seat === null ? '说书人' : `${seat} 号`;
}
