import {
  seatsVisibility,
  type ChannelId,
  type EventVisibility,
  type GameTruth,
} from '@botc/contracts';

/**
 * 聊天事件的收件人（§2.6 "聊天即事件"）。这是频道 → 可见性的唯一映射：
 * - `public` / `st-announce`：全员（公告可读、只有说书人可写，写入权限在 `planChannels`）；
 * - `evil`：当晚的邪恶玩家 + 说书人（说书人始终全知）；
 * - `spectator`：旁观者 + 说书人（旁观者没有座位号，不能写成 `seat:0`）；
 * - `dm:*`：双方座位 + 说书人。
 */
export function chatVisibility(truth: GameTruth, channel: ChannelId): EventVisibility {
  if (channel.kind === 'group') {
    switch (channel.id) {
      case 'public':
      case 'st-announce':
        return 'public';
      case 'evil':
        return seatsVisibility(
          truth.seats
            .filter((seat) => seat.userId !== null && seat.alignment === 'evil')
            .map((seat) => seat.index),
        );
      case 'spectator':
        return 'spectators';
    }
  }
  return seatsVisibility(
    [channel.a, channel.b].flatMap((party) => (party.kind === 'seat' ? [party.index] : [])),
  );
}

/**
 * 聊天正文归一化：压掉换行与连续空白（聊天是单行输入），保留首尾以外的内容。
 * 长度上限由命令 schema 负责，这里只处理"看起来合法但会破坏排版"的字符。
 */
export function normalizeChatText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}
