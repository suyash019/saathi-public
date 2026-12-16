import { test } from "node:test";
import assert from "node:assert/strict";
import { setup } from "../helpers.js";
import { newId } from "../../server/lib/util.js";
import { channelCredibility, sanitizeExerciseName, searchExerciseTutorials } from "../../server/integrations/youtube.js";

const NOW = new Date().toISOString();

function seedPt(db, patientId) {
  const planId = newId();
  db.prepare("INSERT INTO pt_plans(id, patient_id, therapist, visit_frequency, precautions_json, goals_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)").run(
    planId,
    patientId,
    "Synthetic Therapist, PT",
    "3 visits a week",
    JSON.stringify(["Weight bearing as tolerated, right leg"]),
    JSON.stringify(["Walk 300 feet with a rolling walker"]),
    NOW,
    NOW,
  );
  const ex = newId();
  db.prepare(
    `INSERT INTO pt_exercises(id, patient_id, plan_id, name, sets, reps, hold_seconds, times_per_day, days_per_week, assistance, equipment, precautions, instructions, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(ex, patientId, planId, "Quad sets", 2, 10, 5, 2, 7, "Standby", "Towel roll", "Stop for sharp pain", "Tighten the thigh and press the knee down.", NOW, NOW);
  return { planId, ex };
}

function fakeYouTube() {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("/search?")) {
      return {
        ok: true,
        json: async () => ({
          items: [
            { id: { videoId: "vidA" }, snippet: { title: "Quad sets &amp; more", channelTitle: "Random Fitness Fun", thumbnails: { medium: { url: "https://i.ytimg.com/a.jpg" } } } },
            { id: { videoId: "vidB" }, snippet: { title: "Quad sets after knee replacement", channelTitle: "Example Physical Therapy Clinic", thumbnails: { medium: { url: "https://i.ytimg.com/b.jpg" } } } },
          ],
        }),
      };
    }
    return { ok: true, json: async () => ({ items: [{ id: "vidA", status: { embeddable: true } }, { id: "vidB", status: { embeddable: false } }] }) };
  };
  return { calls, fetchImpl };
}

test("prescribed exercises carry documented parameters, plan details and frequency", async () => {
  const { db, patientId, tool } = await setup();
  const { ex } = seedPt(db, patientId);
  const r = await tool("get_prescribed_exercises", {});
  assert.equal(r.ok, true);
  const e = r.data.exercises[0];
  assert.equal(e.frequency_label, "2 sets of 10 reps, hold 5 seconds, twice a day, every day");
  assert.equal(e.sessions_per_week, 14);
  assert.equal(e.plan.therapist, "Synthetic Therapist, PT");
  assert.deepEqual(e.plan.precautions, ["Weight bearing as tolerated, right leg"]);
  const i = await tool("get_exercise_instructions", { exercise_id: ex });
  assert.equal(i.data.exercise.instructions, "Tighten the thigh and press the knee down.");
  const f = await tool("get_exercise_frequency", {});
  assert.equal(f.data.exercises[0].times_per_day, 2);
});

test("without a YouTube key the tutorial search returns clearly labeled placeholders, never real-looking video ids", async () => {
  const { db, patientId, tool } = await setup();
  const { ex } = seedPt(db, patientId);
  const r = await tool("search_exercise_tutorials", { exercise_id: ex });
  assert.equal(r.ok, true);
  assert.equal(r.data.mode, "mock");
  assert.equal(r.data.query, "Quad sets tutorial");
  assert.match(r.data.label, /Connect YouTube in Settings/);
  assert.ok(r.data.results.every((v) => v.mock === true && v.video_id === null && /Connect YouTube in Settings/.test(v.title)));
  assert.match(r.data.disclaimer, /not a substitute for the prescribed instructions/);
});

test("live tutorial search queries '<exercise> tutorial', flags healthcare channels, embeds only when allowed and uses the 7-day cache", async () => {
  const { db } = await setup();
  const { calls, fetchImpl } = fakeYouTube();
  const first = await searchExerciseTutorials({ db, exerciseName: "Quad sets", apiKey: "test-key", fetchImpl });
  assert.equal(first.status, "ok");
  assert.equal(first.cached, false);
  assert.equal(new URL(calls[0]).searchParams.get("q"), "Quad sets tutorial");
  assert.equal(new URL(calls[0]).searchParams.get("maxResults"), "5");
  assert.equal(first.results[0].video_id, "vidB", "credible healthcare channel first");
  assert.equal(first.results[0].credible_source, true);
  assert.equal(first.results[0].embeddable, false);
  assert.equal(first.results[1].title, "Quad sets & more");
  assert.equal(first.results[1].embeddable, true);
  const callsAfterFirst = calls.length;

  const second = await searchExerciseTutorials({ db, exerciseName: "quad sets", apiKey: "test-key", fetchImpl });
  assert.equal(second.cached, true);
  assert.equal(calls.length, callsAfterFirst, "no new API calls");
  assert.equal(second.results.length, 2);

  const expired = await searchExerciseTutorials({ db, exerciseName: "Quad sets", apiKey: "test-key", fetchImpl, now: new Date(Date.now() + 8 * 86400_000) });
  assert.equal(expired.cached, false);
});

test("tutorial search never sends patient identifiers and reports failures as unavailable", async () => {
  const { db } = await setup();
  assert.equal(sanitizeExerciseName("Maya's quad sets <script>", ["Maya", "Ellison"]), "quad sets script");
  assert.equal(channelCredibility("Example Physiotherapy").credible_source, true);
  assert.equal(channelCredibility("Gym Bros").credible_source, false);
  const failing = await searchExerciseTutorials({ db, exerciseName: "Heel slides", apiKey: "k", fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.equal(failing.status, "unavailable");
  assert.deepEqual(failing.results, []);
  assert.match(failing.message, /unavailable/);
});
