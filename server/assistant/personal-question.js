// Keep a question about someone separate from permission to do something.
// An observation is evidence of one event, never proof of a lasting trait.
import { normalizeText } from "../lib/util.js";
import { documentUrl } from "../lib/citations.js";
import { redactSecrets } from "./guards-extra.js";

const words = (s) =>
  normalizeText(s)
    .replace(/[^\p{L}\p{N}'-]+/gu, " ")
    .trim();
const social =
  /\b(?:friendly|shy|outgoing|social|sociable|chatty|talkative|introvert\w*|extrovert\w*|strangers?|friends?|new people|other (?:kids|children)|get(?:s|ting)? (?:on|along) with|meet(?:ing)? (?:my|your|people|someone|others|new)|people (?:he|she|they) (?:hasn.t|haven.t|doesn.t|don.t)|warm(?:s|ing)? up to)\b/;
const traits =
  /^(?:happy|quiet|funny|kind|playful|cheerful|confident|patient|curious|creative|independent|energetic|reserved|calm|polite)$/;

export function personalQuestion(text, names, previous) {
  const q = words(text)
    .replace(/^(?:(?:hey|hi|please|so|and|um|saathi) )+/, "")
    .replace(/^(?:(?:can|could) you tell me (?:if|whether) |do you know (?:if|whether) )/, "")
    .replace(/ (?:right|please|thanks|(?:isn't|doesn't|don't|aren't) (?:he|she|they))$/, "");
  if (previous?.slots?.interaction && /^(?:tell me more|what else|anything else|how (?:do|should) i (?:start|respond))$/.test(q))
    return { kind: "interaction", offset: previous.slots.interaction };
  const subjects = [...names.filter(Boolean).map(words), "he", "she", "they", "my child", "my daughter", "my son"];
  if (
    /^how (?:can|do|should) i (?:say (?:hello|hi)|introduce myself|greet|start a conversation)(?: (?:with|to))? /.test(q) &&
    [...subjects, "him", "her", "them"].some((n) => q.endsWith(" " + n))
  )
    return { kind: "interaction" };
  const owner = ["his", "her", "their", ...subjects.map((n) => n + "'s")].find((n) => q.includes(" " + n + " "));
  if (owner && /\b(?:personality|temperament)\b/.test(q) && /^(?:what|tell me|describe|how)/.test(q)) return { kind: "social" };
  if (
    /^what (?:does|do) /.test(q) &&
    subjects.some((n) => q.startsWith("what does " + n + " ") || q.startsWith("what do " + n + " ")) &&
    /\b(?:like|love|enjoy|prefer) (?:doing|to do)(?: for fun)?$/.test(q)
  )
    return { kind: "activity" };
  const predicate = q.replace(/^(?:is|are|does|do|would|will|how does|how do|how is|how are) /, "");
  const who = subjects.sort((a, b) => b.length - a.length).find((n) => predicate.startsWith(n + " "));
  if (!who) return null;
  const about = predicate.slice(who.length + 1);
  if (q === predicate && (!/^(?:is|are|seems?|likes?|loves?|enjoys?) /.test(about) || !/(?:\?|,\s*right[.!]?)\s*$/i.test(text)))
    return null;
  const focus = about
    .replace(/ (?:kid|person|child|boy|girl)$/, "")
    .replace(/^(?:(?:is|are|seems?|usually|generally|always|very|really|quite|a|an|pretty) )+/, "");
  if (/\b(?:allowed|safe|today|yesterday|now|medicine|dose|allerg\w*|cancel\w*)\b/.test(focus)) return null;
  if (social.test(focus) && !/\b(?:coming|visit|invite|allowed|over|permission|appointment)\b/.test(focus))
    return { kind: "social", topic: focus, description: /^(?:a |an )?[a-z]+$/.test(about) ? about : null };
  if (traits.test(focus)) return { kind: "trait", topic: focus };
  const interest = focus.match(/^(?:likes?|loves?|enjoys?|prefers?|hates?|dislikes?|into|interested in) (.+)$/)?.[1];
  return interest ? { kind: "interest", topic: interest.replace(/^(?:the|a|an|to) /, "") } : null;
}

export function personalAnswer(question, facts, name) {
  const { kind, topic, description, offset = 0 } = question;
  // Use the source passage itself, including any qualifiers or negation.
  const rows = facts
    .filter((f) => ["preference", "today"].includes(f.kind) && !f.status)
    .flatMap((f) =>
      f.citations
        .filter((c) => c.verified && c.document_id && c.quote && !redactSecrets(c.quote).flags.length)
        .map((c) => ({ ...f, text: c.quote, citation: { ...c, url: documentUrl(c.document_id, c.page) } })),
    );
  const quote = row => "“" + row.text.replace(/[*_\x60\[\]]/g, (c) => "\\" + c) + "”";
  const finish = (lead, row) => {
    const lines = row ? [quote(row)] : [];
    return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, citations: row ? [row.citation] : [] };
  };
  if (kind === "activity") {
    const interest = rows.find((r) => r.category === "entertainment" && /\b(?:likes|enjoys|loves)\b/i.test(r.text));
    const example = rows.find((r) => r.kind === "today" && /\b(?:laughed|enjoyed|loved|liked|had fun)\b/i.test(r.text));
    if (interest && example) {
      const lead = "Here’s an activity the family mentions.";
      const lines = [quote(interest), "From today’s notes: " + quote(example)];
      return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, citations: [interest.citation, example.citation] };
    }
    if (interest) return finish("Here’s an activity the family mentions.", interest);
    return example
      ? finish("Here’s one activity mentioned in today’s notes.", example)
      : finish("I couldn’t find any favourite activities in the notes shared with me.");
  }
  const matches = topic ? rows.filter((r) => (" " + words(r.text) + " ").includes(" " + topic + " ")) : [];
  // A passing mention (e.g. turning off background music) says less about
  // enjoyment than a dated observation. Keep explicit likes and dislikes first.
  const mentioned = matches.find(r => r.kind === "preference" &&
    (["food_like", "food_dislike"].includes(r.category) || /\b(?:likes?|dislikes?|enjoys?|loves?|hates?|prefers?)\b/i.test(r.text)))
    ?? matches.find(r => r.kind === "today") ?? matches[0];
  if (mentioned) {
    if (mentioned.kind === "today") return finish("One day doesn’t tell us that. Here’s what happened today.", mentioned);
    const label = { food_like: "Foods " + name + " likes", food_dislike: "Foods " + name + " dislikes" };
    return finish(label[mentioned.category] || "Here’s how the family describes it.", mentioned);
  }
  if (kind === "social" || kind === "interaction") {
    const cues = rows.filter((r) => r.category === "communication");
    const cue = cues.find((r) => /\bwait\b/i.test(r.text));
    const ordered = cue ? [cue, ...cues.filter((r) => r !== cue)] : cues;
    const next = ordered[offset];
    if (next) {
      const lead =
        kind === "social"
          ? (description ? "The notes don’t say whether " + name + " is " + description + "." : "The notes don’t say.") +
            " Here’s a tip for talking with " +
            name +
            "."
          : "Here’s what helps when talking with " + name + ".";
      return { ...finish(lead, next), frameSlots: { interaction: offset + 1 } };
    }
    if (offset) return finish("That’s all I found about communication in these records.");
  }
  return finish("I couldn’t find that in the notes shared with me.");
}
