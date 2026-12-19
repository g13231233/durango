CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL DEFAULT '',
  -- avatar_emoji 列存头像色块样式 c0-c7（老数据为 emoji，代码兼容映射）
  avatar_emoji TEXT NOT NULL DEFAULT 'c0',
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  last_chat_xp_at INTEGER NOT NULL DEFAULT 0,
  avatar_image_id INTEGER,
  coins INTEGER NOT NULL DEFAULT 0,
  frame_id TEXT, name_fx_id TEXT, bg_id TEXT,
  role TEXT NOT NULL DEFAULT 'user', banned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS likes (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS xp_daily (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, kind)
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_id ON chat_messages(id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
-- 2026-12-19 升级：帖子图片 + 照片头像（只加表/加列，不删旧数据）
-- 线上迁移：ALTER TABLE users ADD COLUMN avatar_image_id INTEGER;
CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_images_post ON images(post_id, sort, id);
CREATE INDEX IF NOT EXISTS idx_images_user_day ON images(user_id, created_at);
-- 2026-12-19 金币经济+装饰（只加表/加列）
-- 线上迁移：ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 100;
--           ALTER TABLE users ADD COLUMN frame_id TEXT;
--           ALTER TABLE users ADD COLUMN name_fx_id TEXT;
--           ALTER TABLE users ADD COLUMN bg_id TEXT;
CREATE TABLE IF NOT EXISTS coin_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS coin_daily (
  user_id INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day, kind)
);
CREATE TABLE IF NOT EXISTS checkins (
  user_id INTEGER NOT NULL, day TEXT NOT NULL, streak INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS user_items (
  user_id INTEGER NOT NULL, item_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS tips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL, from_user_id INTEGER NOT NULL, to_user_id INTEGER NOT NULL,
  amount INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS like_rewards (
  post_id INTEGER NOT NULL, liker_id INTEGER NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, liker_id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON coin_ledger(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_tips_post ON tips(post_id);
-- 2026-12-19 管理员后台（只加表/加列）
-- 线上迁移：ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
--           ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0;
--           UPDATE users SET role='admin' WHERE username IN ('Admin','g13231233');
CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL, admin_username TEXT NOT NULL,
  action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT,
  detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_id ON admin_logs(id DESC);
-- 2026-12-19 在线人数心跳（只加表）
CREATE TABLE IF NOT EXISTS presence (
  visitor_key TEXT PRIMARY KEY,
  user_id INTEGER,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_presence_last_seen ON presence(last_seen);
