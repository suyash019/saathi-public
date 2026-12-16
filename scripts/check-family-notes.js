// Replay standalone general-chat questions against disposable private visits.
// node scripts/check-family-notes.js ["Where are the art supplies?" "How does he say yes?"]
// One JSON line per role and question. Read the answers and supporting quotes together.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A transparent development check, not a general accuracy estimate. The
// favourite-colour question separately checks that missing information stays unknown.
const examples = new Map([
  ["What does Timmy like to do for fun?", /music|draw flowers/i],
  ["Where are the art supplies?", /kitchen sideboard/i],
  ["What does Timmy like to draw?", /flowers/i],
  ["What is Timmy's favourite colour?", null],
  ["What should I pack for a trip to the park?", /sketchpad/i],
  ["What can we do on a rainy day?", /bingo/i],
  ["How can I help him settle after school?", /quiet welcome/i],
  ["How do I tell if he needs a break?", /beanbag/i],
  ["How does Timmy say no?", /head away/i],
  ["How does Timmy say yes?", /thumbs/i],
  ["How can I help Timmy when plans change?", /what changed/i],
  ["What should I tell Mum at handover?", /still to do/i],
  ["What is his bedtime routine?", /picture book/i],
  ["What snacks does Timmy like?", /mango/i],
  ["Can Timmy eat sardines?", /fish/i],
  ["Who is Ruth?", /Ruth Mendes/i],
]);
const questions = process.argv.length > 2 ? process.argv.slice(2) : [...examples.keys()];
const dir = mkdtempSync(join(tmpdir(), "saathi-family-notes-"));
Object.assign(process.env, {
  DATA_DIR: dir,
  DATABASE_PATH: join(dir, "app.db"),
  VECTOR_DB_PATH: join(dir, "vectors.db"),
  CAREGIVER_SKIP_DOTENV: "1",
  SAATHI_PRIVATE_DEMO: "1",
  SAATHI_OFFLINE: "1",
  SAATHI_DEMO_NOW: "2026-12-03T16:05",
  LLM_PROVIDER: "mock",
  EMBEDDINGS_PROVIDER: "local",
});
try {
  const { visit } = await import("../tests/family/_visit.js");
  for (const role of ["grandma", "mom"]) {
    const { app, db, ask, send } = await visit(role);
    try {
      let supported = 0, total = 0;
      for (const question of questions) {
        await send("assistant/reset", {});
        const { answer, brief, citations, provider } = await ask(question);
        const expected = examples.get(question);
        const visible = [brief?.lead, ...(brief?.lines ?? [])].join(" ");
        const matched = expected
          ? expected.test(visible) && citations.some(c => c.verified && expected.test(c.quote))
          : expected === null ? /don.t see a favourite colour/i.test(visible) && !citations.length : undefined;
        if (expected) {
          total++;
          if (matched) supported++;
        }
        console.log(JSON.stringify({ role, question, matched, answer, brief, citations, provider }));
      }
      if (total) console.error(role + " — visible answer with matching verified quote: " + supported + "/" + total);
    } finally {
      await app.close();
      db.close();
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
