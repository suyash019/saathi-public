import assert from "node:assert/strict";
import test from "node:test";
import { describeEventTime, parseEventTime } from "../../web/src/components/parent/eventTime.ts";

test("event times preserve local minutes in either clock format", () => {
  for (const [input, expected] of [
    ["02:30 PM", "14:30"], ["2:30pm", "14:30"], [" 2:30 p.m. ", "14:30"],
    ["14:30", "14:30"], ["2:30", "02:30"], ["12:00 AM", "00:00"],
    ["12:00 PM", "12:00"], ["12am", "00:00"], ["12pm", "12:00"],
    ["00:00", "00:00"], ["23:59", "23:59"], ["7:03 AM", "07:03"],
  ]) assert.equal(parseEventTime(input), expected, input);
});

test("incomplete or impossible event times are never rounded or rolled forward", () => {
  for (const input of ["", " ", "2", "2:", "2:3", "24:00", "12:60", "00:30 AM",
    "13:00 PM", "14:30:01", "tomorrow", "-1:30", "2:30 PM extra"]) {
    assert.equal(parseEventTime(input), null, input);
  }
});

test("the confirmation distinguishes midnight, noon and afternoon", () => {
  assert.equal(describeEventTime("00:00"), "00:00 · 12:00 AM");
  assert.equal(describeEventTime("12:00"), "12:00 · 12:00 PM");
  assert.equal(describeEventTime("14:30"), "14:30 · 2:30 PM");
});
