// "For Demonstration Purposes: Use Synthetic Data": a signed-in account can fill itself with its own copy
// of the synthetic demo child (Timmy Miller) and reset it later. Only ever the signed-in account's own
// synthetic child; the shared demo family and real children are never touched (server/family/demo-data.js).
// Limited per account and per connection in server/lib/request-limits.js.
import { setActivePatient } from "../security/auth.js";
import { isSharedDemoAccount, populateDemoData, resetDemoData, syntheticChildren } from "../family/demo-data.js";

export default async function demoDataRoutes(app) {
  const db = app.db;

  app.get("/api/demo-data", async (req) => {
    const me = req.session.caregiver_id;
    return {
      available: !isSharedDemoAccount(db, me),
      children: syntheticChildren(db, me).map((c) => ({ id: c.id, display_name: c.display_name, preferred_name: c.preferred_name })),
    };
  });

  app.post("/api/demo-data", async (req) => {
    const result = await populateDemoData(db, req.session.caregiver_id);
    // Open the synthetic child, as adding a child does.
    setActivePatient(db, req.sessionToken, result.patient.id);
    return result;
  });

  app.delete("/api/demo-data", async (req) => resetDemoData(db, req.session.caregiver_id));
}
