// Development questions chosen to exercise a real family decision on every turn.
// This is a regression check, never a fresh accuracy estimate.
import assert from "node:assert/strict";
import { evaluate } from "./run.js";
const apple = !process.argv.includes("--offline");
const questions = [
  ["Anything I should know before the speech call?", /4:30 PM.*more/i],
  ["What was the new word again?", /talker.*more/i],
  ["What about headphones?", /blue headphones/i],
  [
    "He keeps asking for his iPad, what do I say?",
    /couldn.t verify.*iPad.*communication or entertainment/i,
    /talker|baclofen|picture words/i,
  ],
  ["What does Mom say?", /Mom.*slept badly/i],
  ["Did he like the music?", /laughed.*music/i],
  ["How long should I wait for his answer?", /10 seconds/i],
  ["How did he sleep?", /slept badly.*3 AM/i],
  ["What happened at swimming?", /tired by 2 PM/i],
  ["What should I do to get ready for Lena's call?", /4:30 PM.*more/i],
];
evaluate(
  apple ? "On-device development questions" : "Same development questions without a model",
  questions.map(([question, expected, avoid]) => [
    question,
    async ({ ask }) => {
      const r = await ask(question);
      assert.match(r.visible, expected);
      if (avoid) assert.doesNotMatch(r.answer, avoid);
      else assert.ok(r.citations.some((c) => c.document_id && c.verified));
      assert.equal(r.provider, apple ? "apple-local" : "rules", "Unexpected answer provider");
    },
  ]),
  apple,
);
