-- The admin page (admin.tizcat.com, 2026-12-05): suspending an account, and
-- a record of every staff action.
--
-- A suspended account cannot log in; suspending it also signs it out
-- everywhere (sessions, remembered browsers, linked TizCat browsers).
-- Lifting it lets the person log in again; their TizCat browsers link again
-- with "Turn on sync".
ALTER TABLE users ADD COLUMN suspended_at INTEGER;

-- Who did what, when. Kept when the account is deleted (the email is copied
-- here so the record still says whose account it was).
CREATE TABLE admin_actions (
  id TEXT PRIMARY KEY,                -- "a_" + random
  at INTEGER NOT NULL,                -- milliseconds since 1970
  staff TEXT NOT NULL,                -- the staff email Cloudflare Access confirmed
  action TEXT NOT NULL,               -- resend | signout | suspend | unsuspend | delete | export
  user_id TEXT,
  user_email TEXT,
  detail TEXT
);
CREATE INDEX admin_actions_at ON admin_actions (at);
CREATE INDEX admin_actions_user ON admin_actions (user_id);
