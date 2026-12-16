// Product facts live here, independently of the child's chart. The model may
// select a topic for unfamiliar wording, but does not write product claims.
const answers = {
  purpose: [
    "Saathi helps families coordinate a child’s day.",
    "I can look up shared notes, explain what’s next and help plan around a change.",
    "Try “What did school say today?”",
  ],
  examples: [
    "I can check family notes, explain today’s plan and help fit in an activity.",
    "Try “What’s left today?” or “Fit in 20 minutes of reading after dinner.”",
  ],
  records: [
    "Open Records, or go to Shared with me and choose Available records.",
    "To ask about one document, select it there and choose Ask selected.",
  ],
  upload: [
    "Parents can open Records and choose Add record.",
    "Pick the record type and follow the prompts. If you’re in the carer view, ask a parent to add the file.",
  ],
  sources: [
    "I use the shared records and calendar for care questions.",
    "Open Why / sources under an answer to check the evidence. If something looks wrong, tell me which detail to recheck.",
  ],
  review: [
    "A schedule request in chat starts with a draft.",
    "Check the time and activity before approving. If the plan needs a parent’s approval, the calendar stays unchanged until they approve.",
    "For a provider appointment, confirm the change with the provider separately.",
  ],
  feedback: [
    "I’m sorry this has been frustrating.",
    "What went wrong? If I missed a detail, tell me what to recheck.",
  ],
  slow: [
    "Sorry for the wait.",
    "Some questions take longer when I need to check records or compare times. What were you trying to do?",
  ],
  limits: [
    "I’m a family care assistant.",
    "I can show what’s recorded and where it came from. I can’t diagnose, give medical advice or replace a clinician.",
  ],
  external: [
    "I can help plan around a booking, but I can’t make it for you.",
    "Once it’s confirmed, I can help you fit it into today’s calendar.",
  ],
  personal: [
    "I don’t have personal favourites.",
    "I can help look up preferences the family has recorded.",
  ],
  identity: [
    "I’m Saathi, a family care assistant.",
    "I don’t have verified details about who built this version.",
  ],
  assistant: [
    "I’m Saathi, an AI-assisted family care app.",
    "Some answers come straight from the calendar or notes. For important details, check the source with a parent or caregiver.",
  ],
  routing: [
    "Greetings and straightforward lookups can use built-in replies.",
    "For more complex questions, a configured model can help choose what to check. The label on each answer shows how it was handled.",
  ],
  updates: [
    "A chat reply alone doesn’t mean anyone received a message.",
    "Check the shared plan or family update for what was recorded. Contact the person directly if you need confirmation.",
  ],
  offline: [
    "With the model offline, I can still check shared notes and the calendar while you’re connected.",
    "Without internet, you may only see previously saved information. Reconnect for current answers and reminders.",
  ],
  access: [
    "I can look up records shared with you for this visit.",
    "To ask about one file, open Records, select the file and choose Ask selected.",
  ],
  forecast: [
    "I can’t check live weather here.",
    "If the weather changes an outing, tell me which one and I can help you look at alternatives.",
  ],
};

export function guideAnswer(topic, selected = false) {
  const [lead, ...lines] = selected && ["purpose", "examples", "records", "sources", "access"].includes(topic)
    ? ["I’m Saathi, a family care assistant.", "In this chat I can look up the selected records and show you the source."]
    : answers[topic];
  return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, citations: [], intent: "product_help" };
}

// Configuration is observable without a paid request. It doesn't establish
// that the next inference will succeed, or which provider wrote a past reply.
export function modelStatus({ configured, mode, scoped }) {
  const provider = mode === "apple-local" ? "On-device AI" :
    ["api", "claude-code"].includes(mode) ? "Claude" : "AI";
  const lead = configured ? provider + " is configured for this visit." :
    scoped ? "I can still look up information shared in this chat." :
      "I can still check shared notes and the calendar.";
  const lines = configured ? ["I answered this from the app settings without calling the model."] :
    [scoped ? "Try asking about a detail in the shared information." : "Try “What’s next?” or “What did school say today?”"];
  return { answer: [lead, ...lines].join("\n"), brief: { lead, lines, rest: "" }, intent: "product_help" };
}

function normalize(text) {
  return text.toLowerCase().normalize("NFKC").replace(/[’']/g, "'").replace(/[?!.]+$/, "")
    .replace(/^(?:(?:hi|hello|hey|please|ok|okay)[, ]+)+/, "").replace(/\s+/g, " ").trim();
}

// Only match complete requests. A specific question about a child or event
// should still reach the relevant source even if the user mentions Saathi.
export function guideTopic(text) {
  const q = normalize(text);
  const subject = q.replace(/\b(?:this app|the app|this assistant|saathi|sathi)\b/g, "saathi");
  const status = subject.replace(/^(?:why |how come )?/, "").replace(/ (?:right now|at the moment|today|now)$/, "");
  if (/^(?:why (?:didn't|don't|did not|do not) you use|when do you use|did you (?:actually )?use|do you (?:always )?use) (?:the |a |an )?(?:ai|model|llm|claude)(?: (?:for|on) (?:this|that|every|the last)(?: answer| question| reply)?)?$/.test(q)) return "routing";
  if (/^(?:are you|is (?:saathi|(?:the |your )?(?:ai|ai model|model|llm|claude))) (?:currently |still )?(?:on|off|online|offline|working|available|enabled|disabled|turned on|turned off|connected|running)$/.test(status) ||
      /^(?:(?:what|which) (?:ai |language )?model (?:are you using|does saathi use|is running)|are you using (?:a model|ai|an llm|claude)|(?:ai|model) status)$/.test(status))
    return "model_status";
  if (/^(?:what (?:can (?:i ask(?: you)?|you do)|works) (?:while |when |if )?(?:you(?:'re| are) |the model is )?(?:offline|without (?:ai|a model))|what (?:happens )?if (?:i|we) lose (?:signal|wi-?fi|internet|connection)|can you (?:read|check|search) (?:my |shared )?(?:notes|records|documents|calendar) offline)$/.test(subject)) return "offline";
  if (/^(?:can|could|do) you (?:see|read|access|search) (?:my|our|the|shared) (?:notes|records|files|documents)$/.test(q)) return "access";
  if (/^(?:(?:can|could) you (?:still )?help me(?: get started)?|what (?:do|should|can) i ask|i (?:don't|do not) know what to ask)$/.test(q)) return "examples";
  if (/^(?:where did (?:this|that|your) answer come from|how do i know (?:this|that|it) is (?:right|correct|accurate))$/.test(q)) return "sources";
  if (/^nothing (?:worked|works|is working)$/.test(q)) return "feedback";
  if (/^(?:(?:can|do|does|will|would) (?:i use |we use )?(?:you|saathi) (?:still )?(?:work|help|be available)?\s*(?:offline|without (?:the )?(?:internet|wi-?fi|a connection)|if (?:the |my )?(?:internet|wi-?fi|connection) (?:goes down|drops|is down))|(?:what|how) (?:happens|works|does saathi work) (?:offline|without (?:the )?internet))$/.test(subject)) return "offline";
  if (/^(?:i'm new (?:here|to saathi)[.!]?\s*)?(?:can|could|would) you (?:walk|take|guide) me through saathi$/.test(subject)) return "examples";
  if (/^what(?:'s| is) saathi,? and (?:how (?:can|does) (?:it|saathi|that) help(?: me| us)?(?: plan (?:my|our|the) day)?|what can (?:it|saathi) do)$/.test(subject)) return "purpose";
  if (/^(?:what(?:'s| is| will be) |show me |tell me )?(?:the )?(?:weather|forecast)(?: like)?(?: (?:for |in |this )?(?:today|tomorrow|weekend|tonight|week|morning|evening))?$/.test(q)) return "forecast";
  if (/^(?:what(?:'s| is) saathi(?: (?:for|about|supposed to do))?|what does saathi do|what is (?:your|saathi's) (?:purpose|role)|(?:can you )?(?:explain|tell me) (?:what saathi (?:is|does)(?: for)?|about saathi)|how does saathi work)$/.test(subject)) return "purpose";
  if (/^(?:how (?:can|could|does|do|will) (?:you|saathi) help(?: (?:me|us|my family|a carer|a parent|parents|carers))?(?: today)?|what (?:can|could) (?:you|saathi) (?:do|offer|help)(?: (?:me|us|for me|for us))?(?: with)?|what can i ask (?:you|saathi)|how (?:can|do|should) i use (?:you|saathi)|(?:where|how) (?:do|can|should) i (?:start|get started)(?: with saathi)?|(?:show|give) me (?:some )?examples(?: of what to ask)?)$/.test(subject)) return "examples";
  if (/^(?:why (?:is saathi|are you|is this) |(?:saathi|this|that|your answer|that answer|it) (?:is |was )?|you(?:'re| are) |that(?:'s| was) )(?:(?:so|really|just|completely) )?(?:terrible|awful|bad|useless|unhelpful|frustrating|confusing|wrong|incorrect|inaccurate|not helpful|not working)$/.test(subject) ||
      /^(?:(?:this|that|it) (?:didn't|doesn't|did not) (?:work|help|answer my question)|you (?:got (?:that|it) wrong|misunderstood(?: me)?|missed (?:it|the point))|i (?:hate|don't like) (?:saathi|this|that)|(?:saathi|this|it) sucks)$/.test(subject)) return "feedback";
  if (/^(?:why (?:is saathi|are you|is this) (?:so )?slow|why (?:did|does) (?:it|that|this|saathi) take so long|(?:you|saathi|this) (?:are |is )?(?:too |so )?slow)$/.test(subject)) return "slow";
  if (/^(?:why (?:should|can) i trust (?:you|saathi)|where (?:do|does|are) (?:you|saathi|your answers|these answers|the answers) (?:get (?:your |this |the )?(?:data|information|answers)(?: from)?|come from|coming from)|how (?:can|do) i (?:verify|check) (?:this|that|your answers?|the sources)|how (?:do you|does saathi) know (?:that|this|what [\p{L} -]+ likes)|what (?:are your sources|sources do you use))$/u.test(subject)) return "sources";
  if (/^(?:where (?:are|can i (?:see|find)|do i (?:see|find)) (?:my |the |our |shared )?(?:notes|documents|records)|how (?:can|do) i (?:see|find|search) (?:the |my )?(?:notes|records|documents))$/.test(q)) return "records";
  if (/^how (?:can|do) i (?:add|upload|import|attach) (?:a |an |my |another )?(?:note|record|file|document|pdf|photo)(?: (?:here|to saathi))?$/.test(subject)) return "upload";
  if (/^(?:(?:will|can|does|do) (?:this|saathi|you|that) (?:automatically )?(?:change|update|edit) (?:my |the |our )?(?:calendar|schedule|plan)(?: automatically| without approval)?|how (?:do|can) i (?:change|edit|move|reschedule) (?:a |an |the )?(?:appointment|event|activity)|how (?:do approvals|does approval) work|who (?:can|has to) approve (?:a |the )?(?:changes?|draft))$/.test(subject)) return "review";
  if (/^(?:(?:are you|is saathi) (?:a |my )?(?:doctor|nurse|clinician|healthcare provider)|(?:can you|can saathi) (?:diagnose me|give medical advice))$/.test(subject)) return "limits";
  if (/^(?:can|could|will) (?:you|saathi) (?:book|order|reserve|hire) (?:a |an |me a |us a )?(?:ride|taxi|cab|uber|flight|hotel|restaurant)(?: for (?:me|us))?$/.test(subject)) return "external";
  if (/^who (?:created|made|built|developed|designed) (?:you|saathi)$/.test(subject)) return "identity";
  if (/^what(?:'s| is) (?:your|saathi's) favou?rite [\p{L}-]+$/u.test(subject)) return "personal";
  return null;
}

export function questionAfterFeedback(text) {
  const parts = text.match(/^(.+?)[,.!?:]+\s*((?:what|when|where|who|how|which|why|is|does|did)\b.+)$/i);
  return parts && ["feedback", "slow"].includes(guideTopic(parts[1])) ? parts[2] : null;
}

// Less direct questions about the app get one small, tool-free classification.
// Give the user a useful built-in answer if no model can select a topic.
export function guideHint(text, childNames = []) {
  const q = normalize(text);
  const words = new Set(q.split(/[^\p{L}]+/u));
  if (childNames.some(name => words.has(name.toLowerCase()))) return null;
  if (/[.?!]\s|\b(?:he|she|they|his|her|their|what did|when is|what time|what happened|what's next|tell me about|today|tomorrow|yesterday|log that|can you add|can you move)\b/.test(q)) return null;
  if (/\b(?:your|saathi's) (?:limitations|limits)\b/.test(q)) return "limits";
  if (/\b(?:your|saathi's) (?:answers?|facts?|information|data|sources?|reasoning|evidence)\b/.test(q)) return "sources";
  if (/\b(?:your|saathi's) (?:capabilities|features|purpose|role)\b/.test(q)) return "purpose";
  if (/^(?:saathi|you|your answer|this app) (?:really |totally |completely )?(?:missed|failed|messed|dropped|got|let me down)\b/.test(q)) return "feedback";
  if (/\b(?:this app|this tool|this assistant|using saathi|how to use saathi|how to use this|quick tour|getting started|are you (?:actually )?good at|make this useful)\b/.test(q))
    return /\b(?:notify|send|messages?)\b/.test(q) ? "updates" : "examples";
  if (/^(?:are you|is saathi)\b.*\b(?:human|real person|actual person|ai|chatbot|robot)\b/.test(q)) return "assistant";
  return null;
}

export const GUIDE_INSTRUCTIONS = [
  'Choose the main topic of this question about Saathi, a family care app. Return only JSON in the form {"topic":"examples"}. Replace examples with the best matching topic below.',
  "The available topics and their meanings are listed below. Use feedback for dissatisfaction and sources for checking evidence.",
  "Use examples if the user wants to get started or learn capabilities. Use purpose for why to use the app. Only use records for finding documents. Do not answer the user or invent a feature.",
  ...Object.entries(answers).map(([key, lines]) => key + " = " + lines[0]),
].join("\n");

export function selectedTopic(text, hint) {
  try {
    const selection = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ""));
    const related = {
      examples: ["examples", "purpose", "review", "limits"],
      purpose: ["purpose", "examples", "assistant", "limits"],
      sources: ["sources", "feedback"],
    };
    return (related[hint] ?? [hint]).includes(selection?.topic) ? selection.topic : null;
  } catch {
    return null;
  }
}
