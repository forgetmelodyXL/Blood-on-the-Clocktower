-- M6：聊天分页需要的系统消息标记与（频道, 时间）倒序索引。
-- 系统消息（耳语开始/结束）由服务端写入，`sender_seat` 为 NULL。
ALTER TABLE chats ADD COLUMN IF NOT EXISTS system boolean NOT NULL DEFAULT false;

-- 历史分页按 (channel, at) 倒序 keyset 翻页；id 作为同一毫秒内的稳定次序。
CREATE INDEX IF NOT EXISTS chats_channel_page_idx ON chats (game_id, channel, at DESC, id DESC);
