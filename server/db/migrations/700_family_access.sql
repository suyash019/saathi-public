-- Family access: per-member relationship, permission overrides and time-limited access; Google sign-in
-- identities; QR hand-off invites. Permission presets live in server/family/permissions.js.
ALTER TABLE caregiver_patients ADD COLUMN relationship TEXT;              -- "Grandma", "Dad", "Babysitter"
ALTER TABLE caregiver_patients ADD COLUMN permissions_json TEXT CHECK (permissions_json IS NULL OR json_valid(permissions_json)); -- overrides the role preset
ALTER TABLE caregiver_patients ADD COLUMN access_expires_at TEXT;        -- ISO UTC; past = no access
ALTER TABLE caregiver_patients ADD COLUMN invited_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL;

-- External sign-in identities (OpenID Connect). One caregiver may have several.
CREATE TABLE oauth_identities (
  id TEXT PRIMARY KEY,
  caregiver_id TEXT NOT NULL REFERENCES caregivers(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,                 -- 'google' | 'google-mock'
  subject TEXT NOT NULL,                  -- the provider's stable user id (OIDC sub)
  email TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT,
  UNIQUE (provider, subject)
);
CREATE INDEX idx_oauth_identities_caregiver ON oauth_identities(caregiver_id);

-- Sign-in attempts (state + PKCE verifier) before anyone is signed in. Only the state's hash is stored.
CREATE TABLE oauth_login_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  code_verifier_encrypted TEXT NOT NULL,
  nonce TEXT,
  return_to TEXT NOT NULL DEFAULT '/profiles',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- QR hand-off: a parent invites someone to look after a child. Only the token's sha256 is stored.
CREATE TABLE family_invites (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  created_by TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  role TEXT NOT NULL,                     -- preset: babysitter | family_caregiver | relative | parent
  relationship TEXT,
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  uses INTEGER NOT NULL DEFAULT 0,
  access_hours INTEGER,                   -- optional: membership expires this many hours after accepting
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_family_invites_patient ON family_invites(patient_id, created_at);
