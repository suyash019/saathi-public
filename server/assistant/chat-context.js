import { withinOne } from "./notes-match.js";

// Match the whole message. A greeting followed by a real question still needs routing.
const socialText = text => text.trim().toLowerCase().replace(/['’]/g, "").replace(/[.,!?…👋🙂😊]+/gu, " ").replace(/\s+/g, " ").trim();
const hello = /^(?:(?:hi+|hey+|hello+[a-z]?|helo+|hell+o|hiya|good (?:morning|afternoon|evening))(?: (?:saathi|sathi|there))?)$/;
const checkIn = /^(?:(?:hello|hi|hey|good (?:morning|afternoon|evening)) )?(?:(?:saathi|sathi|there) )?(?:how (?:are|r) (?:you|u)(?: doing| feeling)?|how(?:s| is) (?:it going|your day(?: going)?|everything)|how have you been|whats up|are you there)(?: today)?(?: (?:saathi|sathi))?$/;
const thanks = /^(?:(?:im |i am )?(?:fine|great|good|doing well) )?(?:thanks|thank you|thx)(?: so much| a lot)?(?: (?:saathi|sathi))?$/;
export function socialReply(text, selected = false) {
  const q = socialText(text);
  if (checkIn.test(q)) return "Thanks for asking! I’m ready to help. How’s your day going?";
  if (thanks.test(q)) return "You’re welcome! I’m here if you need anything else.";
  if (/^(?:i(?:m| am) )?(?:doing |pretty |really )?(?:good|well|great|fine)(?: so far)?$/.test(q))
    return "Glad to hear it! What can I help with today?";
  if (/^(?:who are you|what is your name|whats your name|who is saathi)$/.test(q))
    return selected ? "I’m Saathi. I can help you find information in the selected records." : "I’m Saathi, a family care assistant. I can check the plan, look up notes and help you prepare changes for review.";
  if (hello.test(q)) return selected ? "Hi, I’m Saathi. What would you like to know about the selected records?" : "Hi, I’m Saathi. How can I help today?";
  return null;
}
export const isGreeting = text => socialReply(text) !== null;

// Pull a single embedded question out of conversational framing. The caller
// accepts only read intents and keeps the original message in the transcript.
export function embeddedQuestion(text) {
  const q = text.trim().replace(/[’]/g, "'").replace(/[?!.]+$/, "");
  const part = q.match(/^(?:please )?(?:(?:(?:can|could|would) you (?:please |still )?)?(?:tell me|check|show me|look up|remind me)|i (?:was wondering|want to know|need to know)|do you know) ((?:when|what|who|how|where|which)\b[^?!.]+)$/i)?.[1];
  if (!part || /\b(?:and|then|also)\b/i.test(part)) return null;
  return part.replace(/^who (.+) (is|are)$/i, "who $2 $1")
    .replace(/^how (he|she) (tell|show)s (me|us|you) (yes|no)$/i, "how does $1 $2 $3 $4")
    .replace(/^how they (tell|show) (me|us|you) (yes|no)$/i, "how do they $1 $2 $3")
    .replace(/^how (.+?) (is|are|has|have) ((?:been )?(?:doing|feeling)\b.*)$/i, "how $2 $1 $3");
}
export const isRecap = (text) =>
  /\b(?:what (?:did (?:we (?:talk about|discuss)|i (?:ask|say))|were we (?:talking about|discussing))|(?:summari[sz]e|recap) (?:our|this|my) (?:chat|conversation))\b/i.test(
    text,
  );

// Strip conversational framing for lookups, keeping the original transcript intact.
const words = (s) =>
  s
    .toLowerCase()
    .normalize("NFKC")
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{N}'-]+/gu, " ")
    .trim();
// Match the complete question about the current child. A different person, date
// or topic ("how is he doing with speech?") needs its own lookup.
export function wellbeingScope(text, names) {
  const q = words(text)
    .replace(/^(?:i'm |i am )?(?:doing |pretty )?(?:good|great|fine|well) (?:thanks|thank you) /, "")
    .replace(/^(?:(?:can|could) i (?:get|have)|(?:can you |could you )?give me) (?:a )?(?:quick |brief )?(?:sense|summary|idea|update|overview) (?:of|on) /, "")
    .replace(/^(?:(?:hi|hey|hello|saathi|please|so|and|tell me|can you tell me) )+/, "")
    .replace(/^(?:today|so far today) /, "")
    .replace(/ (?:today so far|so far today|so far|today|right now|now|at the moment)$/, "");
  const subjects = [...names.filter(Boolean).map(words), "he", "she", "they", "my son", "my daughter", "my child"];
  const possessives = [...subjects.map(n => n + "'s"), "his", "her", "their"];
  const catchUp = q.match(/^(?:can you |could you )?catch me up on (.+?) day$/);
  if (catchUp && possessives.includes(catchUp[1])) return "all";
  const day = q.match(/^how(?:'s| is| has)? (.+?) day(?: is| has)?(?: been)?(?: going| gone)?$/);
  if (day && possessives.includes(day[1])) return "all";
  if (/^how(?:'s| is| has) today (?:going|been|gone)$/.test(q)) return "all";
  const feelings = q.match(/^how (?:does|do|did) (.+?) feel(?: (at school|at home))?$/);
  if (feelings && subjects.includes(feelings[1]))
    return feelings[2] === "at school" ? "school" : feelings[2] === "at home" ? "home" : "all";
  const match = q.match(/^how(?:'s| is| are| has| have) (.+?)(?: been)?(?: doing| feeling| getting on)?(?: (at school|at home))?$/);
  if (!match || !subjects.includes(match[1])) return null;
  return match[2] === "at school" ? "school" : match[2] === "at home" ? "home" : "all";
}

// Only repair a framing word before an exact subject. Keep names, specific
// questions, action requests and the saved transcript out of fuzzy matching.
const profileWords = ["about", "overview", "introduction", "introduce", "summary", "profile", "background", "rundown"];
function profilePhrasing(q, subjects) {
  const subject = subjects.find(s => q.endsWith(" " + s));
  if (!subject) return q;
  const prefix = q.slice(0, -subject.length);
  const repaired = prefix.replace(/\b[a-z]{4,13}\b/g, word => {
    if (profileWords.includes(word)) return word;
    const matches = profileWords.filter(target => {
      if (withinOne(word, target)) return true;
      if (word.length !== target.length) return false;
      const i = [...word].findIndex((c, j) => c !== target[j]);
      return word[i] === target[i + 1] && word[i + 1] === target[i] && word.slice(i + 2) === target.slice(i + 2);
    });
    return matches.length === 1 ? matches[0] : word;
  });
  return repaired + subject;
}

export function profileTopic(text, names) {
  const targets = names.filter(Boolean).map(words);
  const subjects = [...targets, "he", "she", "they", "him", "her", "them", "my child", "my son", "my daughter",
    "the child", "this child", "this person", "the person i'm looking after"];
  const phrasing = words(text)
    .replace(/^(?:(?:hey|hi|hello|saathi|sathi|please|so|well|um+|uh+|okay|ok|actually|sorry) )+/, "")
    .replace(/(?: (?:hello|hi|hey|please|thanks|saathi|thank you|again|in general))+$/, "")
    .replace(/^(?:i'm|i am) new(?: here| to this)? /, "")
    .replace(/^(?:(?:could|can|would|will) you (?:please )?|i(?:(?:'d| would) like| want) (?:you )?to )/, "")
    .replace(/ as (?:a |the |his |her |their )?(?:new |first time )?(?:carer|caregiver|babysitter)$/, "");
  const q = profilePhrasing(phrasing, subjects);
  const about = q.match(
    /^(?:(?:what (?:can|could|do|would) you )?(?:tell me|share|know|learn|tell us|say|remember)(?: (?:a (?:little|bit|little bit)|some more|more|anything|everything|something|all))? about|what (?:should i|do i need to|should we|do we need to) know about) (.+)$/,
  )?.[1];
  const subject =
    about ??
    q.match(
      /^(?:give (?:me|us) |show (?:me|us) )?(?:(?:a|an|the) )?(?:(?:quick|short|brief|general) )?(?:overview|rundown|summary|introduction|profile|background) (?:of|on|for|to) (.+)$/,
    )?.[1] ??
    q.match(/^(?:(?:help me )?get to know|introduce(?: me to)?|who(?:'s| is)) (.+)$/)?.[1] ??
    q.match(/^what(?:'s| is) (.+) like$/)?.[1] ??
    q.match(/^(?:show me |give me )?(.+)'s (?:profile|overview|background)$/)?.[1];
  // An introduction matches the entire subject. A possessive can instead name a
  // specific preference, appointment or meal. Never substitute an unrelated name.
  if (subjects.includes(subject)) return "overview";
  const person = [...targets, "he", "she", "they", "my child", "my son", "my daughter"];
  const possessive = [...targets.map((n) => n + "'s"), "his", "her", "their", "my child's"];
  const topic = subject ?? q.replace(/^what(?:'s| is| are) /, "");
  const owner = possessive.find((n) => topic.startsWith(n + " "));
  if (owner) {
    const focus = topic.slice(owner.length + 1);
    return /^(?:needs|care needs|background|profile)$/.test(focus) ? "overview" : focus;
  }
  const action = q.match(/^(what|how) (?:does|do|can) (.+?) (like to eat|like|love|enjoy|prefer|communicate|say yes|say no)$/);
  if (action && person.includes(action[2])) return action[3];
  return null;
}
