// General guidance for everyday questions the family's notes don't cover: sourced, for most children,
// never a yes, never for medicine, health, food or danger; and the text to send is short and safe.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDANCE, guidanceFor, draftText } from "../../server/assistant/guidance.js";

test("each entry is sourced, starts 'For most children' and never gives a yes", () => {
  for (const g of GUIDANCE) {
    assert.match(g.line, /^For most children/, g.id);
    assert.doesNotMatch(g.line, /\b(?:yes|it'?s fine to|he can|she can|they can|allowed)\b/i, g.id);
    assert.match(g.source.url, /^https:\/\//, g.id);
    assert.ok(g.source.title && g.source.publisher, g.id);
  }
});

test("everyday topics find their guidance; medicine, health, food and danger never do", () => {
  const cases = {
    screens: ["Can Timmy watch TV", "can he play video games", "is it ok if he watches cartoons"],
    play: ["can he play with his lego", "can he do some drawing with crayons"],
    reading: ["can we read a book together", "can I read him a story"],
    outdoors: ["can he play outside in the garden"],
    rest: ["can he have a nap"],
    active: ["can he ride his bike"],
  };
  for (const [id, qs] of Object.entries(cases)) for (const q of qs) assert.equal(guidanceFor(q)?.id, id, q);
  for (const q of ["can he have his medicine and watch tv", "can he have juice", "he has a fever, can he watch tv", "can he play on the roof", "is it safe to watch tv in the bath", "can you book me a flight", "what's the capital of France", "is he allergic to kiwi"])
    assert.equal(guidanceFor(q), null, q);
});

test("draft texts are short and link-free", () => {
  assert.equal(draftText("Hi **Anjali**, see https://example.com/x now"), "Hi Anjali, see now");
  const long = draftText("a".repeat(300));
  assert.equal(long.length, 200);
  assert.ok(long.endsWith("..."));
});

test("a cut-off last word is read as the one topic that fits the verb, or asked about", async () => {
  const { guessShortTopic } = await import("../../server/assistant/guidance.js");
  assert.deepEqual(guessShortTopic("Can i watch T"), { from: "T", to: "TV" });
  assert.deepEqual(guessShortTopic("can we read a b"), { from: "b", to: "book" });
  assert.equal(guessShortTopic("can he play with it"), null, "a real short word is not a fragment");
  assert.equal(guessShortTopic("is he ok"), null);
  assert.equal(guessShortTopic("what about T"), null, "no matching verb, no guess");
  assert.ok(guessShortTopic("can he play o")?.to || guessShortTopic("can he play o")?.options);
});
