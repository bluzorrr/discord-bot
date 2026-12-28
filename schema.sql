CREATE TABLE IF NOT EXISTS mod_config (guild_id TEXT PRIMARY KEY, log_channel_id TEXT, warn_days INTEGER);
CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, mod_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, data TEXT, created_at INTEGER NOT NULL, expires_at INTEGER);
CREATE INDEX IF NOT EXISTS cases_user ON cases (guild_id, user_id);
CREATE TABLE IF NOT EXISTS bot_status (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, detail TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS verify_config (guild_id TEXT PRIMARY KEY, role_id TEXT NOT NULL, nickname INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS verify_states (state TEXT PRIMARY KEY, guild_id TEXT NOT NULL, user_id TEXT NOT NULL, expires INTEGER NOT NULL, roblox_id TEXT, roblox_name TEXT, confirm TEXT);
CREATE TABLE IF NOT EXISTS verified (guild_id TEXT, user_id TEXT, roblox_id TEXT NOT NULL, roblox_name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (guild_id, user_id));
