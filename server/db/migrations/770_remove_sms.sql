-- Text messages (SMS / Twilio) are no longer a feature: alerts go through in-app, web push and email.
-- Strip "sms" from saved channel choices and the old texting keys from saved notification preferences.
-- The sms_outbox table and the notifications.sms_status / sms_sent_at and caregivers.phone columns stay
-- (unused by texting; SQLite column drops are not worth it). Existing migrations are left unchanged.

-- Family schedule-change alerts: ["sms","push"] -> ["push"]. A member who had only "sms" keeps their
-- on/off choice with no channel; they are not opted in to push or email on their behalf.
UPDATE family_notification_prefs
SET channels_json = (SELECT json_group_array(j.value) FROM json_each(family_notification_prefs.channels_json) j WHERE j.value IS NOT 'sms')
WHERE json_type(channels_json) = 'array'
  AND EXISTS (SELECT 1 FROM json_each(family_notification_prefs.channels_json) j WHERE j.value = 'sms');

-- Text deliveries still waiting (pending, deferred, mid-send or due for a retry) are never sent.
UPDATE family_notification_deliveries
SET status = 'skipped', reason = 'channel_removed', next_attempt_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE channel = 'sms' AND status IN ('pending', 'deferred', 'sending', 'failed');

-- Caregiver notification preferences: the texting switches, number, detail level, hourly limit and the
-- "urgent may still text me" quiet-hours exception.
UPDATE notification_preferences
SET prefs_json = json_remove(prefs_json, '$.sms_enabled', '$.sms_number', '$.sms_detail', '$.sms_max_per_hour', '$.quiet_hours.allow_urgent')
WHERE json_type(prefs_json) = 'object';

-- ... and the per-kind text-message switch: kinds.<kind>.sms.
UPDATE notification_preferences
SET prefs_json = json_set(
  prefs_json,
  '$.kinds',
  json((SELECT json_group_object(k.key, json(json_remove(k.value, '$.sms'))) FROM json_each(notification_preferences.prefs_json, '$.kinds') k WHERE k.type = 'object'))
)
WHERE json_type(prefs_json, '$.kinds') = 'object';
