CREATE TABLE IF NOT EXISTS mod_config (guild_id TEXT PRIMARY KEY, log_channel_id TEXT);
CREATE TABLE IF NOT EXISTS warnings (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, mod_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS warnings_user ON warnings (guild_id, user_id);
CREATE TABLE IF NOT EXISTS bot_status (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, detail TEXT, updated_at INTEGER NOT NULL);
