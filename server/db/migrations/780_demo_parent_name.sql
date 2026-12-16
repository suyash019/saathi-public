-- Keep the original demo login, account ID, permissions and history.
-- Only rename the seeded family. Leave customised profiles and unrelated contacts alone.
UPDATE emergency_contacts
SET name = 'Michelle Rao', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE name = 'Anjali Rao' AND phone = '617-555-0142' AND relationship = 'Mom'
  AND patient_id IN (
    SELECT p.id FROM patients p
    JOIN caregiver_patients cp ON cp.patient_id = p.id
    JOIN caregivers c ON c.id = cp.caregiver_id
    WHERE p.display_name = 'Timmy Rao' AND cp.role = 'parent'
      AND c.email = 'anjali.rao@example.com' AND c.name = 'Anjali Rao'
  );

UPDATE caregivers SET name = 'Michelle Rao'
WHERE email = 'anjali.rao@example.com' AND name = 'Anjali Rao'
  AND id IN (
    SELECT cp.caregiver_id FROM caregiver_patients cp
    JOIN patients p ON p.id = cp.patient_id
    WHERE p.display_name = 'Timmy Rao' AND cp.role = 'parent'
  );
