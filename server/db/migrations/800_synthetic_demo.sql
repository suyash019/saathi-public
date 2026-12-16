-- A private copy of the synthetic demo child (Timmy Miller) that a signed-in account asked for
-- (POST /api/demo-data). The column names the account it was made for; NULL for every other child,
-- including the shared demo family seeded by scripts/seed-demo.js. Reset (DELETE /api/demo-data)
-- removes only children whose column names the signed-in account.
ALTER TABLE patients ADD COLUMN synthetic_owner_id TEXT REFERENCES caregivers(id) ON DELETE CASCADE;
-- At most one synthetic child per account (the cap that keeps POST /api/demo-data idempotent).
CREATE UNIQUE INDEX idx_patients_synthetic_owner ON patients(synthetic_owner_id) WHERE synthetic_owner_id IS NOT NULL;
