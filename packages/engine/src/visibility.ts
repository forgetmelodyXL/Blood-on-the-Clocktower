import { FORBIDDEN_PLAYER_KEYS, type EventVisibility, type Viewer } from '@botc/contracts';

/**
 * 事件路由与深扫（M5 投影层收口）。服务端广播不再手写 visibility 分支，
 * 一律走 `canReceiveEvent`；开发/测试环境再对载荷跑一次深扫。
 */

export function canReceiveEvent(visibility: EventVisibility, viewer: Viewer): boolean {
  // 说书人全知：任何可见性都投递（包括 seat:n 的私聊/夜间步骤）。
  if (viewer.kind === 'st') return true;
  if (visibility === 'public') return true;
  if (visibility === 'st') return false;
  if (visibility === 'spectators') return viewer.kind === 'spectator';
  if (visibility.startsWith('seats:')) {
    if (viewer.kind !== 'player') return false;
    return visibility
      .slice('seats:'.length)
      .split(',')
      .some((raw) => Number(raw) === viewer.seat);
  }
  return viewer.kind === 'player' && visibility === `seat:${viewer.seat}`;
}

/** 非 ST 可见的事件载荷里出现 ST 专属键名即抛错（不静默丢弃，直接暴露实现错误）。 */
export function assertEventPayloadSafe(event: {
  type: string;
  visibility: EventVisibility;
  payload: unknown;
}): void {
  if (event.visibility === 'st') return;
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        if ((FORBIDDEN_PLAYER_KEYS as readonly string[]).includes(key)) {
          throw new Error(`事件泄漏：${event.type}${path}.${key}`);
        }
        walk(value, `${path}.${key}`);
      }
    }
  };
  walk(event.payload, '');
}
