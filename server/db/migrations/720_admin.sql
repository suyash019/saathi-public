-- App-level administration (see server/admin/admin.js).
-- Admin status is never stored: it is computed on every request from ADMIN_EMAILS, the session's sign-in
-- method and the Google identity the session was created with.

-- How each session was created. Only 'google' sessions (live Google OpenID Connect) can be admin.
ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password' CHECK (auth_method IN ('password', 'google', 'google_mock'));
-- The Google identity a 'google' / 'google_mock' session was created with.
ALTER TABLE sessions ADD COLUMN auth_identity_id TEXT REFERENCES oauth_identities(id) ON DELETE CASCADE;

-- When the provider last confirmed the identity's email as verified (set on every successful sign-in).
ALTER TABLE oauth_identities ADD COLUMN email_verified_at TEXT;

-- Disabled accounts cannot sign in and have no sessions.
ALTER TABLE caregivers ADD COLUMN disabled_at TEXT;
ALTER TABLE caregivers ADD COLUMN disabled_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL;
ALTER TABLE caregivers ADD COLUMN disabled_reason TEXT;

CREATE INDEX idx_audit_actor ON audit_log(actor, created_at);
