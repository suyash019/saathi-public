// Additional fictional preferences for the Timmy demo only. Each paragraph is
// both the readable source and its own fixture extraction, so quotes cannot drift.
// Keep dated events, permissions, clinical instructions and appointments in the
// original records. Examples here are possibilities, never completed activities.
import { createHash } from "node:crypto";
import { registerFixtureManifest } from "../ingestion/fixture-replay.js";

const notes = [
  ["drawing", "Drawing together", "entertainment", [
    "One of Timmy’s hobbies is drawing. He likes to draw flowers with Grandma. He draws the petals and likes someone else to add the stems.",
    "The art supplies are in the top drawer of the kitchen sideboard. The drawing paper, crayons and washable markers are all together there.",
    "For colouring at the kitchen table, a strip of tape on each corner keeps the paper still. Leave space for his talker.",
    "Unfinished drawings go in the green folder beside the paper. Timmy likes picking up where he left off.",
  ]],
  ["play", "Things to play at home", "entertainment", [
    "On a rainy day our indoor games include picture bingo and drawing a pretend garden. The bingo cards are in the living room bookcase.",
    "When Timmy is bored, he likes a guessing game. Draw part of an animal and let him guess before you finish the picture.",
    "For a short activity with just a few minutes to spare, take turns adding silly faces to a sheet of paper.",
    "Timmy enjoys reading picture books together. He likes finding the same little character on each page. His books are on the low shelf in the living room.",
  ]],
  ["conversation", "Talking and playing together", "social", [
    "A good conversation starter is to ask Timmy about his drawings. Say hello to him directly and give him time to reply.",
    "When visitors meet Timmy, one person talking at a time works best. He likes to show a visitor a picture before joining a conversation.",
    "To practise taking turns, Timmy and his brother make up a story together. His brother starts a sentence and pauses for Timmy to add a picture word.",
    "For a word game with his talker, pause between verses of a counting song so Timmy has a chance to ask for more.",
  ]],
  ["transitions", "When things change", "autonomy", [
    "When plans change, Timmy finds it easier if we name what changed, then show him a picture of what is happening next.",
    "For transitions between activities, give a little warning. We say ‘one more turn’, then let him finish that turn before tidying up.",
    "If Timmy gets frustrated waiting, show him what comes first and what comes next on two picture cards. The cards are in the green folder.",
  ]],
  ["quiet", "Coming home and winding down", "comfort", [
    "To settle after school, Timmy likes a quiet welcome. Give him a little space before asking lots of questions about his day.",
    "The beanbag is in the quiet corner of the living room, beside the bookcase. That is where Timmy likes a break from busy conversation.",
    "Looking through a picture book together is part of Timmy’s bedtime routine. He likes to turn back to a funny page. I haven’t written down a bedtime hour here.",
    "If a room feels too busy, it helps to turn off background music and let one person speak at a time.",
  ]],
  ["outings", "Getting ready to go out", "other", [
    "For a trip to the park I pack the talker, blue headphones, picture cards and a small sketchpad. Timmy likes drawing things he spots outside.",
    "The outing bag is a backpack on the hook by the front door. There is a spare sketchpad in the front pocket.",
    "On walks Timmy likes a spotting game. Look for two things of the same colour and take turns pointing them out.",
  ]],
  ["home", "Finding things around the house", "other", [
    "The spare clothes are in the labelled basket in the hall cupboard. Timmy likes soft shirts without scratchy tags.",
    "The talker charger has a purple label and usually lives in the cable basket beside the kitchen sideboard.",
    "The school bag hangs on the lower hall hook. The home-school notebook goes in its zipped front pocket.",
  ]],
  ["handover", "What to share at handover", "other", [
    "At handover, please tell Mum what Timmy enjoyed, what was difficult and anything still to do. A short written update is fine.",
    "For a handover about communication, a useful detail is the question you asked and how Timmy answered in his own words or gestures.",
    "If an activity changed, include what you actually did and what helped. Keep anything you are unsure about as a question for the family.",
  ]],
];

export function everydayNotes() {
  return notes.map(([key, title, category, paragraphs]) => {
    const filename = `everyday-${key}.txt`;
    const page = [title, "Timmy · Family notes from Mom · 1 December 2026",
      "Fictional demonstration record", ...paragraphs].join("\n\n");
    const buffer = Buffer.from(page);
    registerFixtureManifest(createHash("sha256").update(buffer).digest("hex"), {
      document_id: "everyday_" + key, filename, title, document_date: "2026-12-01",
      author: "Mom", category: "family_update", pages: 1, page_text: [page],
      facts: paragraphs.map((quote, i) => ({
        fact_id: `pref.${key}_${i + 1}`, entity: "preference", page: 1, quote,
        fields: { category, summary: quote },
      })),
    });
    return { filename, mediaType: "text/plain", buffer };
  });
}
