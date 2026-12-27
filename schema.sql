CREATE TABLE IF NOT EXISTS guild_config (guild_id TEXT PRIMARY KEY, category_id TEXT, staff_role_id TEXT, log_channel_id TEXT, oncall_role_id TEXT, welcome_message TEXT, welcome_title TEXT);
CREATE TABLE IF NOT EXISTS panels (message_id TEXT PRIMARY KEY, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, color INTEGER NOT NULL, button_label TEXT NOT NULL, button_style INTEGER NOT NULL, footer TEXT, image TEXT, thumbnail TEXT);
CREATE TABLE IF NOT EXISTS modules (guild_id TEXT NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY (guild_id, name));
CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT, opener_id TEXT NOT NULL, claimed_by TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_ticket ON tickets (guild_id, opener_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS tickets_channel ON tickets (channel_id);
