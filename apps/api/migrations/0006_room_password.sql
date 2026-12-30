-- 0006_room_password.sql：房间口令（§2.17.4）。
-- 口令哈希单独成列，绝不进 settings：房间详情会对访客下发 settings，
-- 而 password_hash 在任何 DTO 里都只以 hasPassword 布尔出现。

ALTER TABLE games ADD COLUMN password_hash text;
