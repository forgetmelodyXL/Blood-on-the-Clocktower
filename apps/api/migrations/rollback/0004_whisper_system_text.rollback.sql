-- D45 回滚脚本（不参与自动迁移：`migrations/` 只扫一层 .sql，本目录不会被执行）。
-- 只把由 0004 迁移过的系统消息短语改回「耳语」；玩家手打内容不在这两条固定短语里。
--
-- 执行前 dry-run：
--   SELECT count(*) FROM chats
--   WHERE system = true AND (text LIKE '%开始私聊%' OR text LIKE '%的私聊结束%');
BEGIN;

UPDATE chats
SET text = replace(
    replace(text, '开始私聊', '开始耳语'),
    '的私聊结束',
    '的耳语结束'
  )
WHERE system = true
  AND (text LIKE '%开始私聊%' OR text LIKE '%的私聊结束%');

-- 若 0004 已写入 schema_migrations，回滚后需删除版本行，便于修复后重跑：
--   DELETE FROM schema_migrations WHERE version = '0004_whisper_system_text.sql';

COMMIT;
