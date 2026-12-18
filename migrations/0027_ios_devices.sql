CREATE TABLE IF NOT EXISTS ios_devices (device TEXT PRIMARY KEY, principal_id TEXT NOT NULL REFERENCES principals(id), token_id TEXT NOT NULL REFERENCES tokens(id), updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ios_devices_session ON ios_devices(token_id);
CREATE INDEX IF NOT EXISTS ios_devices_owner ON ios_devices(principal_id);
