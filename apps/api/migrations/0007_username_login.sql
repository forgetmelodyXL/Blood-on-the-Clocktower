-- 0007_username_login.sql：昵称与登录名分离（§2.15.10 修订）。
--
--   nickname：显示名，1–20 个可见字符，账号内大小写不敏感唯一；
--   username：登录名，[A-Za-z0-9_]{3,20} 且字母开头，账号内大小写不敏感唯一，注册后不可改；
--   email：可选，个人主页绑定，小写规范化 + 全局唯一（允许多个 NULL）。
--
-- 老账号迁移：优先保留旧 username（合法且唯一）；否则清空后生成 user_<id 片段>。
-- 昵称、邮箱与历史对局（seats/games 的 user_id 引用）都不变。

ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ALTER COLUMN username DROP NOT NULL;

COMMENT ON COLUMN users.username IS '登录名：账号必填，大小写不敏感唯一，注册后不可改';
COMMENT ON COLUMN users.email IS '可选邮箱：个人主页绑定，小写唯一，允许多个 NULL';

-- 1) 不符合新规则的旧用户名不再作为登录名（该账号改用下面的生成值）。
UPDATE users
   SET username = NULL
 WHERE kind = 'account'
   AND username IS NOT NULL
   AND username !~ '^[A-Za-z][A-Za-z0-9_]{2,19}$';

-- 2) 大小写不敏感重名：保留创建最早的一行，其余改为生成值。
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY lower(username) ORDER BY created_at, id) AS rn
    FROM users
   WHERE kind = 'account' AND username IS NOT NULL
)
UPDATE users
   SET username = NULL
 WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- 3) 其余账号生成稳定登录名：user_ + 12 位 uuid 片段（17 位，字母开头）。
UPDATE users
   SET username = 'user_' || substr(replace(id, '-', ''), 1, 12)
 WHERE kind = 'account' AND username IS NULL;

-- 4) 唯一索引：登录名只约束账号；昵称唯一不再要求先绑定邮箱。
DROP INDEX IF EXISTS users_username_key;
DROP INDEX IF EXISTS users_account_username_key;
CREATE UNIQUE INDEX users_account_username_key
  ON users (lower(username))
  WHERE kind = 'account' AND username IS NOT NULL;

DROP INDEX IF EXISTS users_account_nickname_key;
CREATE UNIQUE INDEX users_account_nickname_key
  ON users (lower(nickname))
  WHERE kind = 'account';
