-- Remembered browsers (2026-11-29). After a correct password, the browser
-- gets a private cookie (__Host-tz_known, 90 days, renewed at each log-in);
-- its later log-ins to the same account skip the bot check (Turnstile).
-- Bots trying stolen passwords never hold one, so they still meet the
-- check. Only a hash of the cookie is kept here. A password reset clears
-- all of an account's rows; a password change keeps only the browser that
-- made it; deleting the account removes them (and so will "sign out
-- everywhere"). Logging out keeps the row: that is the point.
CREATE TABLE known_browsers (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,        -- milliseconds since 1970
  expires_at INTEGER NOT NULL
);
CREATE INDEX known_browsers_user ON known_browsers (user_id);
