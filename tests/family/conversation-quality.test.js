import test from "node:test";
import assert from "node:assert/strict";
import { useTempDocumentsDir } from "../documents/doc-helpers.js";
import { visit } from "./_visit.js";
process.env.SAATHI_PRIVATE_DEMO = "1";
process.env.SAATHI_OFFLINE = "1";
process.env.LLM_PROVIDER = "mock";
useTempDocumentsDir();

// Development conversations observed during the review. Never include these in a held-out score.
export const conversations = [
  ["Ruth was supposed to meet us but she just called off. What should I do?"],
  ["Ruth cancelled today", "Sorry, she just called back. She's coming after all. Is the park still on?"],
  ["Ruth cancelled, what do we do?", "Could we go to the arts centre instead?", "What time do we have to be back?"],
  ["Ruth cancelled today", "He picked art", "Has the plan actually changed yet?", "Did Mom get the update?"],
  ["What should I do to get ready for Lena's call?", "What was the new word again?"],
  ["How do I know if Timmy needs a break without him telling me?"],
  ["Mom said swimming was cancelled, is that what the school wrote?"],
  ["Do we have permission to watch cartoons on the iPad for an hour?"],
  ["Which allergies does the school note mention?", "What did the teacher say about his energy?"],
  ["He had a great nap yesterday, right? How long was it?"],
];
const checks = [
  [[/Park with Ruth.*5:00 PM.*5:55 PM/i]],
  [null, [/park with Ruth.*5:00 PM/i, /pharmacy|refill/i]],
  [null, [/43 min there/i], [/5:55 PM.*Dinner/i, /bath|talker/i]],
  [null, null, [/still.*calendar|unchanged/i, /baclofen/i], [/can.t confirm.*notified/i]],
  [[/Speech therapy.*4:30 PM.*more/i, /on shift|text me/i], [/more/i]],
  [[/leans.*left.*talker.*beanbag/i, /baclofen/i]],
  [[/swimming today.*tired by 2 PM/i, /new word|cancelled today/i]],
  [[/permission|confirm.*family|ask.*family/i, /baclofen|talker|leg stretches/i]],
  [
    [/couldn.t verify|don.t see/i, /kiwi|fish|swimming|more/i],
    [/tired by 2 PM/i, /sandwich/i],
  ],
  [[/can.t verify|don.t have|couldn.t verify/i, /4:30|baclofen|slept badly/i]],
];
const visible = (r) => [r.brief?.lead, ...(r.brief?.lines ?? [])].join(" ");
test("ten development conversations", async (t) => {
  const { app, db, send, pid } = await visit();
  const school = db.prepare("SELECT id FROM documents WHERE patient_id=? AND title LIKE '%School%'").get(pid).id;
  const baseline = db.prepare("SELECT id,status,version FROM tasks WHERE patient_id=? ORDER BY id");
  const before = baseline.all(pid);
  for (const [i, scene] of conversations.entries())
    await t.test(scene.at(-1), async () => {
      const scope = i === 8 ? { document_ids: [school] } : {};
      await send("assistant/reset", scope);
      for (const [turn, text] of scene.entries()) {
        const r = await send("assistant/messages", { text, mode: i === 2 ? "voice" : "text", ...scope });
        const check = checks[i][turn];
        if (check) {
          assert.match(visible(r), check[0], visible(r));
          if (check[1]) assert.doesNotMatch(visible(r), check[1]);
          if ([0, 1, 2, 4, 5, 6].includes(i) || (i === 8 && turn === 1))
            assert.ok(
              r.citations.some((c) => c.verified && c.document_id),
              text,
            );
        }
        if (i === 8) assert.ok(r.citations.every((c) => c.document_id === school));
        if (i === 1 && turn === 1) assert.ok(!r.alternatives && !r.decision);
      }
    });
  assert.deepEqual(baseline.all(pid), before);
  assert.equal(db.prepare("SELECT count(*) n FROM schedule_proposals WHERE patient_id=?").get(pid).n, 0);
  await app.close();
});
