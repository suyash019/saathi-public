// Notes matching for Ask Saathi: topic vs context words, the child's names ignored, honest "missing"
// topics, and light typo repair that never touches medicine or food names. Pure functions, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { questionWords, relevantFacts, missingTopics, correctTypos, FOOD_WORDS } from "../../server/assistant/notes-match.js";

const names = ["Timmy", "Timmy Miller"];
const facts = [
  { kind: "plan", text: "Park with Ruth (5:00 PM): Ruth takes Timmy to the park while Grandma makes dinner." },
  { kind: "safety", text: "Brakes on and seat belt fastened before every transfer." },
  { kind: "preference", text: "Dinner (18:00)" },
  { kind: "preference", text: "Blue noise-cancelling headphones and counting songs help him calm down." },
  { kind: "allergy", text: "Allergy: Kiwi fruit (itchy mouth and lips, mild)" },
  { kind: "today", from: "Mom", text: "I'm on shift 2:30-7:00 PM. Text me rather than call." },
];

test("question words split into topic and context; the child's name and filler never count", () => {
  assert.deepEqual(questionWords("Can Timmy watch TV before dinner?", { names }), { topic: ["tv"], context: ["before", "dinner"] });
  assert.deepEqual(questionWords("when is dinner?", { names }).topic, ["dinner"], "only context words: they become the topic");
  assert.deepEqual(questionWords("What snacks can I give him?", { names }).topic, ["snacks"], "a meal word is the subject unless it sets the time");
  assert.deepEqual(questionWords("is it ok if his friend comes over", { names }).topic, ["friend"]);
  assert.deepEqual(questionWords("wher are his headphones", { names }).topic, ["headphones"], "a mistyped question word is not a topic");
});

test("a note must share a topic word; shared context words alone match nothing", () => {
  assert.deepEqual(relevantFacts("Can Timmy watch TV before dinner?", facts, { names }), [], "dinner, before and Timmy are not what the question is about");
  assert.deepEqual(missingTopics("Can Timmy watch TV before dinner?", facts, { names }), ["tv"]);
  const calm = relevantFacts("he's covering his ears, what helps him calm down?", facts, { names });
  assert.match(calm[0].text, /headphones/);
  assert.ok(!calm.some((f) => f.kind === "safety"));
  assert.deepEqual(relevantFacts("Does Timmy Miller have a plan?", [{ kind: "preference", text: "Timmy Miller likes trains." }], { names, min: 2 }), [], "the child's name is not a match");
});

test("notes match on who wrote them, and a time question prefers notes with a clock time", () => {
  const hits = relevantFacts("what time does mom get home", facts, { names });
  assert.match(hits[0].text, /2:30-7:00 PM/);
  assert.deepEqual(missingTopics("what time does mom get home", facts, { names }), ["home"]);
});

test("permission questions can be limited to the family's rules and notes", () => {
  const onlyRules = relevantFacts("can he have kiwi", facts, { names, kinds: ["safety", "preference"] });
  assert.ok(!onlyRules.some((f) => f.kind === "allergy"));
});

test("typo repair fixes one-letter slips in known words and nothing else", () => {
  const vocab = ["dinner", "speech", "headphones", "therapy", "baclofen", "chocolate"];
  const protect = new Set(["baclofen", ...FOOD_WORDS]);
  assert.equal(correctTypos("wat time is dinnr", vocab, protect), "wat time is dinner");
  assert.equal(correctTypos("wen is speach therapy", vocab, protect), "wen is speech therapy");
  assert.equal(correctTypos("wher are his headphnes", vocab, protect), "wher are his headphones");
  assert.equal(correctTypos("can I give two baclofn", vocab, protect), "can I give two baclofn", "medicine names are never corrected");
  assert.equal(correctTypos("can he have chocolat", vocab, protect), "can he have chocolat", "food names are never corrected");
  assert.equal(correctTypos("xather", ["bather", "rather"], new Set()), "xather", "two candidates: leave it as typed");
  assert.equal(correctTypos("wen", ["when"], new Set()), "wen", "words under 5 letters are left alone");
  assert.equal(correctTypos("what noises bother him", ["mother", "noises"], new Set()), "what noises bother him", "a real word is never 'corrected' into another");
});

test("times and numbers are never topics", () => {
  assert.deepEqual(questionWords("Can Timmy watch TV at 5PM?", { names }).topic, ["tv"]);
  assert.deepEqual(questionWords("is he ok to play for 20 minutes at 4:30", { names }).topic, ["play"]);
});

test("two-letter typos are repaired only for long words, only to one schedule word, never near medicine", () => {
  const vocab = ["dinner", "speech"];
  const strong = ["dinner", "speech", "therapy", "baclofen", "laundry"];
  const protect = new Set(["baclofen"]);
  assert.equal(correctTypos("Can Timmy Have diinerr", vocab, protect, strong), "Can Timmy Have dinner");
  assert.equal(correctTypos("give the baclofeenn", vocab, protect, strong), "give the baclofeenn", "never near a medicine name");
  assert.equal(correctTypos("can he have dinr", vocab, protect, strong), "can he have dinr", "short words get at most one letter");
  assert.equal(correctTypos("xiinerr", vocab, protect, strong), "xiinerr", "the first letter must match");
  assert.equal(correctTypos("another", vocab, protect, ["anthers", "anchors"]), "another", "real words are never changed");
});

test("the spelling pass preserves real words and never promotes arbitrary record text", () => {
  const known = ["friend", "alone", "afford", "dinner", "speech"];
  const q = "Is he friendly? Does he get along? A friend called. Can she afford dinner?";
  assert.equal(correctTypos(q, known, new Set(), ["friend","alone","dinner"]), q);
  assert.equal(correctTypos("friendship tonight, affrd is a note word", known, new Set(), ["friend","dinner"]),
    "friendship tonight, affrd is a note word");
});
