-- Red-team finding 9: bind each Google sign-in state to the browser that started it (sha256 of a
-- short-lived httpOnly cookie), so a callback link sent to someone else can't sign them in.
ALTER TABLE oauth_login_states ADD COLUMN browser_binding_hash TEXT;
DELETE FROM oauth_login_states;
