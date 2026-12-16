-- Red-team finding 2: child profiles accepted any timezone text (up to ~1 MB). Reset values that can't
-- be an IANA zone name; the app now validates with Intl on create, and localNow() falls back safely.
UPDATE patients SET timezone = 'America/New_York'
WHERE timezone IS NULL OR length(timezone) > 64 OR (timezone NOT LIKE '%/%' AND timezone NOT IN ('UTC', 'GMT', 'Etc/UTC'))
   OR timezone GLOB '*[^A-Za-z0-9/_+-]*';
UPDATE caregivers SET timezone = 'America/New_York'
WHERE timezone IS NOT NULL AND (length(timezone) > 64 OR timezone GLOB '*[^A-Za-z0-9/_+-]*');
