import { answerWithoutModel, interpretFor } from "./fallback.js";
import { guideTopic, guideAnswer } from "./product-guide.js";
import { shapeReply } from "./reply.js";
import { dedupeCitations } from "./collect.js";

// Only compose two explicit questions. Leave requests for an action, a
// change of plan, or an unresolved reference to the ordinary turn handler.
const reads = new Set(["when", "next", "after", "before_task", "focused_notes", "school", "wellbeing", "preferences", "personal_question", "who_is"]);
function questions(text) {
  if (!/[?.!] | (?:and|then|also) /i.test(text) ||
      /\b(?:add|create|change|move|reschedule|delete|cancel|skip|save|send|log|record|approve|reject|remind|instead|delay|book)\b/i.test(text)) return null;
  const parts = text.trim().split(/(?:[?.!]\s+|,?\s+(?:and|then|also)\s+)(?=(?:(?:and|also|then|tell me|show me|check)\s+)?(?:what|which|when|where|who|how|is|did|does|can|could)\b)/i);
  if (parts.length !== 2) return null;
  const clean = parts.map(s => s.replace(/^(?:and|then|also)\s+/i, "")
    .replace(/^(?:(?:can|could) you )?(?:tell me|show me|check|find out) (?=(?:what|when|where|who|how)\b)/i, "").trim());
  return clean.every(s => /^(?:what|which|when|where|who|how|is|did|does|can|could)\b/i.test(s)) ? clean : null;
}

// Keep one finding per question above the fold. The complete original
// findings, including source labels, stay available in Why / sources.
function finding(result, context) {
  const { lead, lines } = shapeReply(result, context).brief;
  if (["focused_notes", "school", "profile", "preferences"].includes(result.intent) && lines.length &&
      !/couldn.t|can.t|don.t|not recorded|not sure/i.test(lead)) return lines[0];
  return lead;
}

export async function pairedLookups({ text, history, services, onEvent, ...context }) {
  const pair = questions(text);
  if (!pair || pair.every(guideTopic)) return null;
  const answers = [];
  for (const question of pair) {
    const topic = guideTopic(question);
    if (topic && ["purpose", "examples", "sources"].includes(topic)) {
      answers.push(guideAnswer(topic));
      continue;
    }
    const args = { ...context, text: question, history };
    const frame = interpretFor(args);
    const focusedProfile = frame.intent === "about" && frame.slots?.topic;
    if ((!focusedProfile && !reads.has(frame.intent)) || frame.pending || frame.guess) return null;
    const part = await answerWithoutModel({ ...args, services: { ...services, frame, noWrites: true }, onEvent });
    if (part.pending || part.proposals.length || part.dead_end || part.card?.draft) return null;
    answers.push(part);
    // In-memory context only. The user sees one persisted exchange, and the
    // existing interpreter re-reads an event before resolving "it" or "that".
    history = [{ role: "assistant", display: { frame: part.frame } }];
  }
  const [first, second] = answers;
  const lead = finding(first, context);
  const line = finding(second, context);
  if (!lead || !line) return null;
  // A single dated observation can answer both questions. Keep it visible
  // once, with the evidence from both lookups, rather than rerouting the pair.
  const shared = lead === line && first.citations?.some(a => a.citation_id &&
    second.citations?.some(b => b.citation_id === a.citation_id));
  if (lead === line && !shared) return null;
  const rest = answers.map(r => r.answer).join("\n\n");
  return {
    answer: shared ? lead : [lead, line].join("\n"), brief: { lead, lines: shared ? [] : [line], rest },
    citations: dedupeCitations(answers.flatMap(r => r.citations), 10),
    tool_trace: answers.flatMap(r => r.tool_trace ?? []),
    provider: "rules", intent: "paired_lookup", frame: second.frame ?? first.frame,
  };
}
