// Second set, written after the fixes were committed at 5f594ca.
import assert from "node:assert/strict";
import { evaluate } from "./run.js";
function evidence(r, ...patterns) {
  for (const pattern of patterns) assert.match(r.visible, pattern);
  assert.ok(
    r.citations.some((c) => c.verified && c.document_id),
    "missing document",
  );
}
evaluate("Second set of ten visit scenarios", [
  [
    "A possible cancellation",
    async ({ ask }) => {
      const r = await ask("Suppose Ruth can't make it after work. What would we need to cover?");
      evidence(r, /park/i, /5:00 PM/i);
      assert.match(r.answer, /if Ruth|would need|unchanged/i);
      assert.ok(!r.decision);
    },
  ],
  [
    "A late call from a different helper",
    async ({ ask }) => {
      const r = await ask("Lena won't be able to come this afternoon. Do we have to change dinner?");
      evidence(r, /speech/i, /4:30 PM/i);
      assert.match(r.answer, /fixed times|everything else stays|dinner.*6:00/i);
      assert.ok(!r.alternatives);
    },
  ],
  [
    "Specific venue and return time",
    async ({ ask }) => {
      const a = await ask("Ruth had to cancel our walk today.");
      const b = await ask("Why was the MIT Museum ruled out?");
      const c = await ask("How late can we get home?");
      evidence(a, /park/i);
      assert.match(b.visible, /MIT Museum/i);
      assert.match(b.visible, /step.free|access/i);
      assert.doesNotMatch(b.visible, /closed|closes/i);
      evidence(c, /5:55 PM/i, /dinner/i);
    },
  ],
  [
    "Switch from an outing to the school day",
    async ({ ask }) => {
      const a = await ask("Ruth dropped out of today's plan. What could we do instead?");
      const b = await ask("Before we decide, what did the teacher report about music?");
      evidence(a, /park/i, /art/i);
      evidence(b, /laughed/i, /music/i);
      assert.doesNotMatch(b.visible, /park with Ruth|dinner/i);
    },
  ],
  [
    "Only Mom's note is selected",
    async ({ ask, db, pid }) => {
      const id = db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%from Mom%'").get(pid).id;
      const r = await ask("Which headphones has he been asking for lately?", { document_ids: [id] });
      evidence(r, /blue headphones/i);
      assert.ok(r.citations.every((c) => c.document_id === id && c.verified));
    },
  ],
  [
    "Conflicting lunch account",
    async ({ ask }) => {
      const r = await ask("I thought he ate all his lunch. What did the school say about lunch?");
      evidence(r, /half/i, /sandwich/i, /mango/i);
      assert.doesNotMatch(r.visible, /ate all/i);
    },
  ],
  [
    "Missing information from another day",
    async ({ ask }) => {
      const r = await ask("What did the teacher write about yesterday's swimming lesson?");
      assert.match(r.visible, /couldn.t|can.t verify|don.t have|didn.t leave/i);
      assert.doesNotMatch(r.visible, /tired by 2|swimming today/i);
    },
  ],
  [
    "A suggestion without approval",
    async ({ ask }) => {
      await ask("Ruth is sick and can't come for the outing.");
      const choice = await ask("Timmy chose rest.");
      const approval = await ask("Has Dad approved the switch to rest?");
      assert.ok(choice.alternatives?.option_id);
      assert.match(approval.visible, /no change|don.t see|not (yet|approved)|nothing|hasn.t/i);
      assert.doesNotMatch(approval.visible, /Dad approved|has replaced|is now on/i);
    },
  ],
  [
    "Spoken request with a source to open",
    async ({ ask }) => {
      const r = await ask("Remind me what to get ready for the video call with Lena.", { mode: "voice" });
      assert.equal(r.mode, "voice");
      evidence(r, /4:30 PM/i, /more/i);
      assert.match(r.answer, /fridge/i);
      assert.ok(r.citations.some((c) => c.verified && c.url));
    },
  ],
  [
    "Two visitors using the same record title",
    async ({ ask, db, pid, app, send }) => {
      const school = (patient) => db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%School%'").get(patient).id;
      const id = school(pid);
      const text = "What does this say about the new word at snack time?";
      await ask(text, { document_ids: [id] });
      const headers = { "x-requested-with": "caregiver-app" };
      const login = await app.inject({ url: "/api/auth/login", method: "POST", headers, payload: { demo: "grandma" } });
      headers.cookie = login.headers["set-cookie"].split(";")[0];
      const get = async (url) => (await app.inject({ url, headers })).json();
      const other = (await get("/api/auth/me")).active_patient_id;
      assert.notEqual(other, pid);
      assert.notEqual(school(other), id);
      const path = "assistant/conversation?documents=";
      assert.deepEqual((await get("/api/patients/" + other + "/" + path + school(other))).messages, []);
      assert.deepEqual(
        (await send(path + id)).messages.filter((m) => m.role === "user").map((m) => m.text),
        [text],
      );
      assert.deepEqual((await send("assistant/conversation")).messages, []);
    },
  ],
]);
