-- D45：「耳语」→「私聊」一次性数据迁移。
-- 只改服务端写入的系统消息（system = true）；玩家手打的"耳语"是原始内容，保持原样。
--
-- 迁移前先做 dry-run（在业务库执行，不改数据）：
--   SELECT count(*) AS total FROM chats WHERE system = true AND text LIKE '%耳语%';
--   SELECT id, channel, at, text FROM chats WHERE system = true AND text LIKE '%耳语%' ORDER BY at LIMIT 20;
-- 迁移前备份该表：pg_dump -t chats <db> > chats.before-d45.sql
-- 回滚见 migrations/rollback/0004_whisper_system_text.rollback.sql（不需要重跑本文件）。
--
-- 只替换固定短语，顺序从长到短，最后兜底把残留的"耳语"改为"私聊"：
UPDATE chats
SET text = replace(
    replace(replace(text, '开始耳语', '开始私聊'), '结束耳语', '结束私聊'),
    '耳语',
    '私聊'
  )
WHERE system = true
  AND text LIKE '%耳语%';
