-- Retire calendar credentials and operational state without affecting Google sign-in or care tasks.
DELETE FROM integration_accounts WHERE provider = 'google_calendar';
DELETE FROM oauth_states WHERE provider = 'google_calendar';
DROP TABLE IF EXISTS calendar_sync_map;

DELETE FROM job_runs WHERE job = 'calendar_sync';

UPDATE notification_preferences
SET prefs_json = json_remove(prefs_json, '$.kinds.integration')
WHERE json_type(prefs_json, '$.kinds.integration') IS NOT NULL;
