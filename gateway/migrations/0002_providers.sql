-- Additive. The gateway talks to outside services itself, so it keeps its own approvals.
-- What an app may see of each connected service, chosen by the owner for that app. Existing apps get nothing.
ALTER TABLE principals ADD COLUMN grants TEXT NOT NULL DEFAULT '[]';
-- What the owner is shown is kept encrypted in secrets, under approval:<id>.
CREATE TABLE approvals (
  id TEXT PRIMARY KEY, principal_id TEXT NOT NULL, by_name TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, digest TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER, result TEXT);
CREATE INDEX approvals_open ON approvals(status, principal_id);
