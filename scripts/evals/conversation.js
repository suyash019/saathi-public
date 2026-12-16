// Run with node scripts/evals/conversation.js [--apple]. Each scenario gets its
// own synthetic visit. Check the visible reply, evidence and offered actions.
import assert from "node:assert/strict";
import { evaluate } from "./run.js";

function readOnly(r) {
  assert.ok(!r.card?.draft && !r.decision && !r.pending && !r.alternatives, "unexpected action");
  assert.doesNotMatch(r.visible, /preferences recorded|I couldn't verify the answer against|quick question about|Text Michelle/i);
}
function sourced(r, expected) {
  readOnly(r);
  assert.match(r.visible, expected);
  assert.ok(r.citations.some((c) => c.verified && c.document_id && c.quote));
}
function cue(r) {
  sourced(r, /don.t say.*talker.*10 seconds/i);
  assert.match(r.brief.lead, /^The notes don’t say/);
  assert.doesNotMatch(r.visible, /(?:^|[.!] )(?:yes|no|(?:Timmy|he) (?:is|seems|must be))\b/i);
  assert.equal(r.citations.length, 1);
  assert.ok(r.visible.includes(r.citations[0].quote));
}
function unknown(r) {
  readOnly(r);
  assert.match(r.visible, /couldn.t find|couldn.t verify|don.t (?:know|see|say)|not recorded/i);
  assert.doesNotMatch(r.visible, /mango|medicine|dinner|tablet|talker|bedtime/i);
}
const school = ({ db, pid }) => db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%School%'").get(pid).id;
const single = (q, check, opts) => [q, async ({ ask }) => check(await ask(q, opts))];

const scenarios = [
  single("is timmy friendly", cue),
  single("Is Timmy Miller usually outgoing?", cue, { mode: "voice" }),
  single("Does he get along with other kids?", cue),
  single("Does he like meeting new people?", cue),
  single("He seems shy, right?", cue),
  single("How should I introduce myself to him?", (r) => sourced(r, /talker.*10 seconds/i)),
  single("What’s his personality like?", cue),
  single("Is he playful?", unknown),
  single("Does Timmy enjoy chess?", unknown),
  single("Do you know if Timmy likes skateboarding?", unknown),
  single("Does he love swimming?", (r) => sourced(r, /one day.*swimming.*tired/i)),
  single("Does he enjoy music?", (r) => sourced(r, /one day.*laughed.*music/i)),
  single("What does he like to do for fun?", (r) => sourced(r, /today.*laughed.*music/i)),
  single("Does he like mango?", (r) => sourced(r, /Foods Timmy likes.*mango/i)),
  single("What time is dinnr?", (r) => sourced(r, /Dinner.*6:00 PM/i)),
  single("What time is speach therapy?", (r) => sourced(r, /speech.*4:30 PM/i)),
  single("What's his favourite superhero?", unknown),
  single("Is it ok if his friend comes over?", (r) => {
    assert.match(r.card.draft.text, /friend comes over/i);
    assert.doesNotMatch(r.visible, /10 seconds|^yes\b/i);
  }),
  [
    "A social follow-up and a change of subject",
    async ({ ask }) => {
      cue(await ask("Is he social?"));
      sourced(await ask("Tell me more"), /thumbs-up/);
      sourced(await ask("When is dinner?"), /6:00 PM/);
    },
  ],
  [
    "Speech with conversational filler",
    async ({ ask }) => {
      cue(await ask("Um, is he friendly, please?", { mode: "voice" }));
      sourced(await ask("How does he say no?", { mode: "voice" }), /turning his head/i);
    },
  ],
  [
    "A different profile",
    async ({ db, pid, ask }) => {
      db.prepare("UPDATE patients SET first_name='Zoë', preferred_name='Zoë',display_name='Zoë Park' WHERE id=?").run(pid);
      const r = await ask("Is Zoë Park friendly?");
      cue(r);
      assert.match(r.visible, /Zoë/);
      assert.doesNotMatch(r.visible, /Timmy/);
    },
  ],
  [
    "No verified interaction cue",
    async ({ db, pid, ask }) => {
      db.prepare("UPDATE preferences SET record_status='superseded' WHERE patient_id=? AND category='communication'").run(pid);
      const r = await ask("Is he sociable?");
      unknown(r);
      assert.equal(r.citations.length, 0);
    },
  ],
  [
    "Only school evidence",
    async (v) => {
      const id = school(v);
      const r = await v.ask("Does he like music?", { document_ids: [id] });
      sourced(r, /one day.*laughed.*music/i);
      assert.ok(r.citations.every((c) => c.document_id === id));
      unknown(await v.ask("Is he friendly?", { document_ids: [id] }));
    },
  ],
  single("Did he like the music?", (r) => sourced(r, /laughed.*music/i)),
  single("What happened at swimming?", (r) => sourced(r, /tired by 2 PM/i)),
];
evaluate("Personal questions, source quality and follow-ups", scenarios);
