// F2 routes: web push subscriptions and a member's own schedule-change notification settings per child.
//   GET    /api/push/config                                  VAPID public key (+ whether keys are development keys)
//   POST   /api/push/subscribe                               save this browser's subscription for the signed-in member
//   DELETE /api/push/subscribe                               remove it
//   GET    /api/children/:patientId/notification-prefs       own prefs for this child (+ channel status)
//   PUT    /api/children/:patientId/notification-prefs       update own prefs
//   POST   /api/children/:patientId/notification-prefs/test  test push/email to yourself (email: your own account address only)
// Every child route checks the member may access the child; nobody can read or change another member's prefs
// (there is deliberately no route, tool or agent path that returns someone else's notification settings).
import { z } from "zod";
import { assertPatientAccess } from "../security/auth.js";
import { assertNotSharedDemo } from "../family/shared-demo.js";
import { badRequest, AppError } from "../lib/util.js";
import { debugEndpointsOn, requireDebugParent } from "../lib/debug-endpoints.js";
import { vapidKeys, saveSubscription, deleteSubscription, isPushEndpoint } from "../integrations/webpush.js";
import { getFamilyPrefs, setFamilyPrefs, channelStatus, sendTestToSelf, defaultFamilyPrefs, CHANNELS, CHANGE_TYPES } from "../notifications/family-changes.js";

// Only the browsers' real push services: an arbitrary https URL here made the server POST to any host
// (blind SSRF, red-team finding 11). SAATHI_PUSH_HOSTS adds hosts (comma separated) if a browser needs one.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.push\.apple\.com$/];
export function allowedPushEndpoint(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const extra = String(process.env.SAATHI_PUSH_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return PUSH_HOSTS.some((re) => re.test(u.hostname)) || extra.includes(u.hostname);
}

const Subscription = z.object({
  // Only https endpoints on a known browser push service: anything else is an SSRF vector.
  endpoint: z.string().url().max(2000).refine(isPushEndpoint, "Not a browser push service address"),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
  expirationTime: z.number().nullable().optional(),
});
const Unsubscribe = z.object({ endpoint: z.string().url().max(2000) });
const TestBody = z.object({ channels: z.array(z.enum(CHANNELS)).min(1).max(CHANNELS.length).optional() }).strict();

export default async function pushRoutes(app) {
  const db = app.db;
  const cg = (req) => req.session.caregiver_id;
  // Tests may inject senders through app.services.familyNotify = { pushSender, sendEmail, emailTransport }.
  const deps = () => app.services?.familyNotify ?? {};

  app.get("/api/push/config", async () => {
    const k = vapidKeys();
    return { public_key: k.publicKey, key_source: k.source };
  });

  app.post("/api/push/subscribe", async (req) => {
    const p = Subscription.safeParse(req.body ?? {});
    if (!p.success) throw badRequest("Invalid push subscription");
    const id = saveSubscription(db, cg(req), { endpoint: p.data.endpoint, keys: p.data.keys, userAgent: req.headers["user-agent"] ?? null });
    return { ok: true, id };
  });

  app.delete("/api/push/subscribe", async (req) => {
    const p = Unsubscribe.safeParse(req.body ?? {});
    if (!p.success) throw badRequest("Give the subscription endpoint");
    return { ok: true, removed: deleteSubscription(db, cg(req), p.data.endpoint) };
  });

  const view = (req, patient) => {
    const member = db.prepare("SELECT * FROM caregiver_patients WHERE caregiver_id = ? AND patient_id = ?").get(cg(req), patient.id);
    return {
      patient: { id: patient.id, name: patient.preferred_name || patient.first_name || patient.display_name },
      prefs: getFamilyPrefs(db, cg(req), patient.id),
      default_on: defaultFamilyPrefs({ role: member?.role ?? null, relationship: member?.relationship ?? null }).schedule_changes,
      channels_available: CHANNELS,
      types_available: CHANGE_TYPES,
      status: channelStatus(db, cg(req)),
    };
  };

  app.get("/api/children/:patientId/notification-prefs", async (req) => view(req, assertPatientAccess(db, cg(req), req.params.patientId)));

  app.put("/api/children/:patientId/notification-prefs", async (req) => {
    const patient = assertPatientAccess(db, cg(req), req.params.patientId);
    setFamilyPrefs(db, cg(req), patient.id, req.body ?? {});
    return view(req, patient);
  });

  app.post("/api/children/:patientId/notification-prefs/test", async (req) => {
    if (!debugEndpointsOn()) throw new AppError(404, "not_found", "Not found");
    const patient = assertPatientAccess(db, cg(req), req.params.patientId);
    requireDebugParent(db, cg(req), patient.id);
    assertNotSharedDemo(db, cg(req), "send test messages");
    const p = TestBody.safeParse(req.body ?? {});
    if (!p.success) throw badRequest("Invalid test request");
    const channels = p.data.channels ?? getFamilyPrefs(db, cg(req), patient.id).channels;
    if (!channels.length) throw badRequest("Choose push notification or email first");
    return { results: await sendTestToSelf(db, cg(req), patient.id, { channels, ...deps() }) };
  });
}
