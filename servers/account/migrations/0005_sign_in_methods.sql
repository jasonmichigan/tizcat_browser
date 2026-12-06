-- Sign in with Google, Microsoft and GitHub (2026-12-05).
--
-- One person, one account, any number of ways to sign in: a password and/or
-- one account at each provider. An account made with a provider has no
-- password: its users row has kdf = 'none' and empty salt and verifier, so
-- no password ever matches it. It can get one later through "Forgot your
-- password?" (which, like any reset, clears the synced copy).
CREATE TABLE identities (
  provider TEXT NOT NULL,             -- google | microsoft | github
  subject TEXT NOT NULL,              -- the provider's own lasting ID for the person
  user_id TEXT NOT NULL,
  email TEXT,                         -- the address the provider gave, as shown to the person
  created_at INTEGER NOT NULL,        -- milliseconds since 1970
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
-- At most one account at each provider per TizCat account.
CREATE UNIQUE INDEX identities_user_provider ON identities (user_id, provider);

-- Accounts with no password lock their synced data with a sync passphrase,
-- chosen the first time sync is turned on (shared/vault.js, the same way a
-- password locks it). Only a verifier is kept, as for passwords; vault_key
-- holds the sync key locked with it. Accounts with a password leave these
-- empty: their password locks the sync key.
ALTER TABLE users ADD COLUMN sync_salt TEXT;
ALTER TABLE users ADD COLUMN sync_verifier TEXT;
