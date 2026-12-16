-- Saathi is only for parents of disabled children and the family/caregivers they invite. The old
-- professional roles (the column default 'primary_caregiver', and 'backup_caregiver') become 'parent'.
-- New rows are always written with an explicit role (createPatient writes 'parent').
UPDATE caregiver_patients SET role = 'parent' WHERE role IN ('primary_caregiver', 'backup_caregiver');
