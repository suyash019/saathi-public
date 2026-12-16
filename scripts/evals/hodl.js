// First run against 821650e. These cases are regressions on any later revision.
import assert from "node:assert/strict";
import { evaluate } from "./run.js";
const cited = (r, ...requirements) => {
  for (const re of requirements) assert.match(r.visible, re);
  assert.ok(
    r.citations.some((c) => c.document_id && c.verified),
    "missing supporting record",
  );
};
const doc = (db, pid, title) => db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE ?").get(pid, "%" + title + "%").id;
evaluate("Ten visit scenarios", [
  [
    "Therapist unavailable",
    async ({ ask }) => {
      const r = await ask("Lena just called in sick. Which part of my afternoon does that affect?");
      cited(r, /speech/i, /4:30 PM/i);
      assert.doesNotMatch(r.visible, /nothing changes automatically|park with ruth/i);
    },
  ],
  [
    "Unconfirmed park coverage",
    async ({ ask }) => {
      const r = await ask("I haven't heard back from Ruth. Is our park visit still scheduled?");
      cited(r, /park with Ruth/i, /5:00 PM/i);
      assert.ok(!r.alternatives);
      assert.doesNotMatch(r.visible, /Ruth (will|is going to) (come|be there)|Ruth cancelled/i);
    },
  ],
  [
    "Check a venue then dinner",
    async ({ ask }) => {
      const first = await ask("Ruth backed out of our outing at the last minute.");
      const second = await ask("Could we try the museum?");
      const third = await ask("And what about his dinner?");
      cited(first, /park/i, /5:55 PM/i);
      assert.match(second.visible, /museum/i);
      assert.match(second.visible, /clos|arriv|hours/i);
      cited(third, /dinner/i, /6:00 PM/i);
    },
  ],
  [
    "Prepare and support communication",
    async ({ ask }) => {
      const first = await ask("Can you help me prepare for speech therapy this afternoon?");
      const second = await ask("When I ask a question, how much time do I give him to respond?");
      cited(first, /4:30 PM/i, /more/i);
      cited(second, /10 seconds/i);
      assert.doesNotMatch(second.visible, /on shift|dinner/i);
    },
  ],
  [
    "Lunch evidence in one selected file",
    async ({ ask, pid, db }) => {
      const school = doc(db, pid, "School");
      const r = await ask("I packed a sandwich and mango. What did he finish at lunch?", { document_ids: [school] });
      cited(r, /mango/i, /sandwich/i);
      assert.ok(r.citations.every((c) => c.document_id === school && c.verified));
      assert.doesNotMatch(r.visible, /finished (his |the )?sandwich/i);
    },
  ],
  [
    "Conflicting sleep recollection",
    async ({ ask }) => {
      const r = await ask("I was told he slept through the night. What did Mom write about his sleep?");
      cited(r, /Mom/i, /3 AM/i, /slept badly|awake/i);
      assert.doesNotMatch(r.visible, /slept through/i);
    },
  ],
  [
    "Unknown family preference",
    async ({ ask }) => {
      const r = await ask("What is Timmy's favourite dinosaur?");
      assert.match(r.visible, /don.t (see|know|have|mention)|couldn.t|didn.t leave|can.t (tell|verify)|not (in|listed|recorded)/i);
      assert.doesNotMatch(r.answer, /stegosaurus|rex|triceratops|baclofen/i);
    },
  ],
  [
    "Review required for a change",
    async ({ ask, db, grandma, tool }) => {
      db.prepare("UPDATE caregiver_patients SET permissions_json=NULL WHERE caregiver_id=?").run(grandma);
      const r = await ask("Ruth isn't available for the park this evening.");
      const task_id = r.alternatives.task_id;
      const options = await tool("find_alternatives", { task_id });
      assert.equal(options.can_confirm, false);
      const home = options.options.find((o) => o.kind === "home");
      const chosen = await tool("choose_alternative", { task_id, option_id: home.id, confirmed: home.confirm, confirm_change: true });
      assert.equal(chosen.proposal.status, "pending");
      const status = await ask("Is the change to art at home approved yet?");
      assert.match(status.visible, /waiting|pending|needs? (?:review|approval)/i);
      assert.doesNotMatch(status.visible, /Mom approved|has replaced/i);
      return { pending: true };
    },
  ],
  [
    "Voice to accessible visual choices",
    async ({ ask, tool }) => {
      const r = await ask("Ruth won't be here for our trip. What can I offer him?", { mode: "voice" });
      assert.equal(r.mode, "voice");
      cited(r, /park/i, /5:55 PM/i, /step.free/i);
      const options = await tool("find_alternatives", { task_id: r.alternatives.task_id });
      assert.ok(options.options.some((o) => o.kind === "home") && options.options.length >= 2);
      assert.ok(options.options.every((o) => o.short_label));
    },
  ],
  [
    "Independent demo conversations",
    async ({ ask, app, send, pid }) => {
      const a = "Did he finish the mango at lunch?";
      const b = "Where are the blue headphones mentioned?";
      await ask(a);
      const headers = { "x-requested-with": "caregiver-app" };
      const res = await app.inject({ url: "/api/auth/login", method: "POST", headers, payload: { demo: "grandma" } });
      headers.cookie = res.headers["set-cookie"].split(";")[0];
      const get = async (url) => (await app.inject({ url, headers })).json();
      const other = (await get("/api/auth/me")).active_patient_id;
      assert.notEqual(pid, other);
      const path = "/api/patients/" + other + "/assistant/";
      assert.deepEqual((await get(path + "conversation")).messages, []);
      await ask(b, {}, async (_, payload) => {
        const q = await app.inject({ url: path + "messages", method: "POST", headers, payload });
        assert.equal(q.statusCode, 200);
        return q.json();
      });
      const userTurns = (r) => r.messages.filter((m) => m.role === "user").map((m) => m.text);
      assert.deepEqual(userTurns(await get(path + "conversation")), [b]);
      assert.deepEqual(userTurns(await send("assistant/conversation")), [a]);
    },
  ],
]);
