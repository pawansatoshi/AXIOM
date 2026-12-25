// General-purpose, keyless, multilingual dynamic knowledge & evidence retrieval engine.
// Uses only lawful public APIs with fixed HTTPS hostnames (SSRF-safe), bounded timeouts,
// D1 caching, parallel multi-source retrieval, relevance ranking, low-confidence filtering,
// extractive answer composition, and RAG grounding context for AI provider synthesis.
//
// Design invariants:
// - Zero hardcoded question-answer pairs or benchmark-specific branches.
// - Language auto-detection across Unicode scripts and common Latin languages.
// - Dynamic source planning scored from query structure & mode (not brittle keyword gates).
// - Strict provenance: every claim returned has a canonical HTTPS URL, source name, and score.

export interface Citation {
  title: string;
  url: string;
  source_name: string;
  published_at?: string;
}

export interface EvidenceItem {
  source_id: "wikipedia" | "wikidata" | "openalex" | "crossref" | "news" | "weather" | "github";
  source_name: string;
  title: string;
  snippet: string;
  url: string;
  lang: string;
  published_at?: string;
  score: number;
}

export interface QueryAnalysis {
  raw: string;
  lang: string;
  script: string;
  cleanQuery: string;
  terms: string[];
  isCodeTransform: boolean;
  isTemporal: boolean;
  isAcademic: boolean;
  isWeatherLike: boolean;
  isTechLike: boolean;
  locationHint: string;
}

export interface RetrievalResult {
  ok: boolean;
  intent: "news" | "weather" | "paper" | "factual" | "multi" | "none";
  lang: string;
  cached: boolean;
  fetched_at: string;
  sources_queried: string[];
  sources_hit: string[];
  confidence: number;
  evidence: EvidenceItem[];
  grounding_context: string;
  answer: string;
  citations: Citation[];
}

export interface ResearchResult {
  ok: boolean;
  intent: "news" | "weather" | "paper" | "factual" | "multi" | "none";
  lang: string;
  cached: boolean;
  fetched_at: string;
  answer: string;
  citations: Citation[];
  sources_queried?: string[];
  sources_hit?: string[];
  confidence?: number;
}

const SCRIPT_LANGS: readonly [RegExp, string, string][] = [
  [/[\u0900-\u097F]/, "hi", "devanagari"],
  [/[\u0980-\u09FF]/, "bn", "bengali"],
  [/[\u0B80-\u0BFF]/, "ta", "tamil"],
  [/[\u0C00-\u0C7F]/, "te", "telugu"],
  [/[\u0A80-\u0AFF]/, "gu", "gujarati"],
  [/[\u0A00-\u0A7F]/, "pa", "gurmukhi"],
  [/[\u0C80-\u0CFF]/, "kn", "kannada"],
  [/[\u0D00-\u0D7F]/, "ml", "malayalam"],
  [/[\u0B00-\u0B7F]/, "or", "odia"],
  [/[\u0600-\u06FF]/, "ar", "arabic"],
  [/[\u0400-\u04FF]/, "ru", "cyrillic"],
  [/[\u3040-\u30FF]/, "ja", "japanese"],
  [/[\uAC00-\uD7AF]/, "ko", "hangul"],
  [/[\u4E00-\u9FFF]/, "zh", "han"],
  [/[\u0370-\u03FF]/, "el", "greek"],
  [/[\u0590-\u05FF]/, "he", "hebrew"],
  [/[\u0E00-\u0E7F]/, "th", "thai"],
];

// Compact, language-level grammatical stopwords (function words only — never topic/domain terms).
const GENERIC_STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "am",
  "of", "in", "on", "at", "to", "for", "from", "by", "with", "about", "into", "over", "under", "between",
  "and", "or", "but", "if", "then", "than", "so", "as", "that", "this", "these", "those",
  "what", "who", "whom", "whose", "where", "when", "why", "how", "which", "much", "many",
  "do", "does", "did", "can", "could", "will", "would", "shall", "should", "may", "might", "must",
  "have", "has", "had", "me", "my", "you", "your", "it", "its", "we", "our", "they", "their",
  "tell", "explain", "describe", "give", "briefly", "simply", "please", "compare", "vs", "versus",
  "summarize", "summary", "overview", "show", "find", "list", "define", "meaning", "info", "information",
  "de", "la", "le", "les", "des", "du", "un", "une", "et", "est", "en", "que", "qui", "dans", "pour", "par", "comment", "quel", "quelle", "combien", "quoi", "où", "quand", "pourquoi",
  "el", "los", "las", "una", "del", "por", "con", "para", "como", "cómo", "qué", "quién", "dónde", "cuándo", "es", "son",
  "der", "die", "das", "ein", "eine", "und", "ist", "sind", "wie", "wer", "wo", "wann", "warum", "von", "mit", "für", "über",
  "क्या", "है", "हैं", "था", "थे", "थी", "होता", "होती", "होते", "कौन", "कहाँ", "कहां", "कब", "क्यों", "कैसे", "कितना", "कितनी", "कितने",
  "का", "की", "के", "को", "में", "से", "पर", "और", "या", "एक", "यह", "वह", "इस", "उस", "जो", "कि", "भी", "ही", "ने", "बताओ", "बताइए", "समझाओ", "बारे", "वाला", "वाली",
  "কি", "কী", "কে", "কোথায়", "কখন", "কেন", "কিভাবে", "এর", "ও", "এবং", "হয়", "একটি",
  "என்ன", "யார்", "எங்கே", "எப்போது", "ஏன்", "எப்படி", "மற்றும்", "ஒரு",
  "ఏమిటి", "ఎవరు", "ఎక్కడ", "ఎప్పుడు", "ఎందుకు", "ఎలా", "మరియు", "ఒక",
]);

const LATIN_LANG_HINTS: readonly [string, RegExp][] = [
  ["fr", /(?:^|[\s"'(-])(?:comment|pourquoi|qu'est-ce|quelle|quel|avec|dans|pour|sont|fonctionne|capitale|histoire)(?:$|[\s?.!,;:])/i],
  ["es", /(?:^|[\s¿¡"'(-])(?:cómo|qué|quién|dónde|cuándo|por qué|cuál|sobre|historia|funciona|capital|entre|término)(?:$|[\s?.!,;:])/i],
  ["de", /(?:^|[\s"'(-])(?:wie|was|wer|wo|wann|warum|welche|funktioniert|geschichte|hauptstadt|zwischen|über)(?:$|[\s?.!,;:])/i],
  ["pt", /(?:^|[\s"'(-])(?:como|qual|quem|onde|quando|por que|funciona|história|sobre|entre)(?:$|[\s?.!,;:])/i],
  ["it", /(?:^|[\s"'(-])(?:come|quale|chi|dove|quando|perché|funziona|storia|della|degli)(?:$|[\s?.!,;:])/i],
];

const SUPPORTED_WIKI_LANGS = new Set([
  "en", "hi", "bn", "ta", "te", "gu", "pa", "kn", "ml", "or",
  "ar", "ru", "ja", "ko", "zh", "el", "he", "th", "fr", "es", "de", "pt", "it",
]);

const NEWS_LOCALES: Record<string, { hl: string; gl: string; ceid: string }> = {
  hi: { hl: "hi", gl: "IN", ceid: "IN:hi" },
  bn: { hl: "bn", gl: "IN", ceid: "IN:bn" },
  ta: { hl: "ta", gl: "IN", ceid: "IN:ta" },
  te: { hl: "te", gl: "IN", ceid: "IN:te" },
  fr: { hl: "fr", gl: "FR", ceid: "FR:fr" },
  es: { hl: "es-419", gl: "US", ceid: "US:es-419" },
  de: { hl: "de", gl: "DE", ceid: "DE:de" },
  pt: { hl: "pt-BR", gl: "BR", ceid: "BR:pt-419" },
  ja: { hl: "ja", gl: "JP", ceid: "JP:ja" },
  en: { hl: "en-IN", gl: "IN", ceid: "IN:en" },
};

export function detectLanguage(raw: string): { lang: string; script: string } {
  const s = String(raw || "");
  if (/[\u3040-\u30FF]/.test(s)) return { lang: "ja", script: "japanese" };
  if (/[\uAC00-\uD7AF]/.test(s)) return { lang: "ko", script: "hangul" };
  let best: { lang: string; script: string; count: number } | null = null;
  for (const [re, lang, script] of SCRIPT_LANGS) {
    const matches = s.match(new RegExp(re.source, "g"));
    const count = matches ? matches.length : 0;
    if (count > 0 && (!best || count > best.count)) best = { lang, script, count };
  }
  if (best && best.count >= 2) return { lang: best.lang, script: best.script };
  for (const [lang, re] of LATIN_LANG_HINTS) {
    if (re.test(s)) return { lang, script: "latin" };
  }
  return { lang: best ? best.lang : "en", script: best ? best.script : "latin" };
}

function tokenizeUnicode(raw: string): string[] {
  const s = String(raw || "")
    .normalize("NFKC")
    .replace(/['’]s\b/gi, "")
    .replace(/[^\p{L}\p{N}\p{M}\s+#._-]+/gu, " ")
    .toLowerCase();
  const rawTokens = s.split(/\s+/).map((t) => t.replace(/^[-_.]+|[-_.]+$/g, "")).filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    if (tok.length < 2 && !/\d/.test(tok)) continue;
    if (GENERIC_STOPWORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
  }
  return out.slice(0, 14);
}

export function analyzeQuery(rawQuery: string, mode = "quick"): QueryAnalysis {
  const raw = String(rawQuery || "").trim().slice(0, 400);
  const { lang, script } = detectLanguage(raw);
  const isCodeTransform = /^\s*(?:write\s+(?:a|an|me)?\s*(?:function|script|component|class|sql|regex|unit\s+test|program|code)|refactor\s+|debug\s+this|fix\s+(?:this|the)\s+(?:bug|error|code)|implement\s+|create\s+a\s+repo)/i.test(raw) && mode !== "research";

  const currentYear = new Date().getUTCFullYear();
  const temporalYear = new RegExp(`\\b(?:${currentYear - 1}|${currentYear}|${currentYear + 1})\\b`);
  const isTemporal = temporalYear.test(raw) ||
    /\b(?:latest|today|yesterday|this\s+week|this\s+month|current|recent|breaking|news|headlines|update|updates|score|election|launched|released|announced)\b/i.test(raw) ||
    /(?:ताज़ा|ताजा|आज|हाल|समाचार|खबर|ख़बर|न्यूज़|अभी|वर्तमान|अपडेट)/.test(raw) ||
    /(?:actualités|noticias|nachrichten|новости|ニュース|أخبار)/i.test(raw);

  const isAcademic = mode === "research" ||
    /^(?:paper|papers|research|study|studies|arxiv|doi|citation|journal):/i.test(raw) ||
    /\b(?:paper|papers|study|studies|research|journal|peer[- ]reviewed|doi|preprint|meta[- ]analysis|experiment|theorem|algorithm|mechanism|evidence|clinical|trial)\b/i.test(raw) ||
    /(?:शोध|अध्ययन|पेपर|वैज्ञानिक|सिद्धांत)/.test(raw);

  const wxEn = /\b(?:weather|forecast|temperature|rain|humidity|climate\s+now)\b/i.test(raw);
  const wxHi = /(?:मौसम|तापमान|बारिश|पूर्वानुमान)/.test(raw);
  const wxFr = /\b(?:météo|température)\b/i.test(raw);
  const wxEs = /\b(?:clima|tiempo\s+en|pronóstico)\b/i.test(raw);
  const isWeatherLike = wxEn || wxHi || wxFr || wxEs;

  let locationHint = "";
  if (isWeatherLike) {
    const mEn = /\b(?:in|for|at|of)\s+([\p{L}\s-]{2,40})/iu.exec(raw);
    const mHi = /([\p{L}-]{2,40})\s*(?:का|की|के|में)\s*(?:मौसम|तापमान|बारिश)/u.exec(raw);
    const mClean = (mEn?.[1] || mHi?.[1] || "").replace(/[?।!.,;:]+/g, "").trim();
    if (mClean && !GENERIC_STOPWORDS.has(mClean.toLowerCase())) locationHint = mClean;
  }

  const isTechLike = mode === "coding" ||
    /\b(?:library|framework|package|sdk|api|github|repo|repository|open[- ]source|npm|pypi|crate|compiler|runtime|database|protocol|rfc|cli|docker|kubernetes)\b/i.test(raw);

  const strippedPrefix = raw
    .replace(/^(?:wiki|wikipedia|paper|papers|research|study|arxiv|define|explain|describe|summarize|summarise|overview(?:\s+of)?):\s*/i, "")
    .replace(/\b(?:peer[- ]reviewed|meta[- ]analysis|research|studies|study|papers|paper|articles|article|review|summarize|summarise|overview|latest|current|recent|breaking|today|yesterday|this\s+week|this\s+month)\b/gi, " ")
    .replace(/[?।!]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const terms = tokenizeUnicode(strippedPrefix);
  const cleanQuery = (terms.length ? terms.join(" ") : strippedPrefix).slice(0, 140);

  return {
    raw,
    lang,
    script,
    cleanQuery,
    terms,
    isCodeTransform,
    isTemporal,
    isAcademic,
    isWeatherLike,
    isTechLike,
    locationHint,
  };
}

export type SourceId = "wikipedia" | "wikidata" | "openalex" | "crossref" | "news" | "weather" | "github";

export function planSources(analysis: QueryAnalysis, mode = "quick"): SourceId[] {
  if (!analysis.raw || analysis.isCodeTransform || analysis.terms.length === 0) return [];
  const scores: Record<SourceId, number> = {
    wikipedia: 0.9,
    wikidata: 0.72,
    openalex: analysis.isAcademic ? 0.95 : mode === "research" ? 0.78 : 0.25,
    crossref: analysis.isAcademic ? 0.75 : 0.1,
    news: analysis.isTemporal ? 0.98 : mode === "research" ? 0.45 : 0.15,
    weather: analysis.isWeatherLike && analysis.locationHint ? 1.0 : 0,
    github: analysis.isTechLike ? 0.76 : 0,
  };
  const ranked = (Object.entries(scores) as [SourceId, number][])
    .filter(([, s]) => s >= 0.45)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  return ranked.slice(0, 4);
}

export interface CapabilityPlan {
  mode: "quick" | "research" | "coding" | "team" | "writing" | "education" | "translate" | "dictionary";
  roles: string[];
  needsLiveWeb: boolean;
  needsVision: boolean;
  needsDocs: boolean;
}

/**
 * Automatically selects the right underlying AXIOM mode, specialist role perspective,
 * and retrieval strategy from the user's natural message and attachments — with no
 * manual mode buttons required and zero hardcoded question/answer pairs.
 */
export function inferCapabilityPlan(
  rawQuery: string,
  opts: { hasAttachments?: boolean; hasImages?: boolean } = {},
): CapabilityPlan {
  const q = String(rawQuery || "").trim();
  const hasImages = Boolean(opts.hasImages);
  const hasDocs = Boolean(opts.hasAttachments);
  const analysis = analyzeQuery(q, "quick");

  // 1. Translation request (English, Hinglish & multilingual phrasing)
  if (/^(?:translate|translation|anuvaad)\b/i.test(q) ||
      /\b(?:translate\s+(?:this|the|into|to|from)|in\s+(?:hindi|english|spanish|french|german|tamil|bengali|japanese|arabic|marathi|gujarati|telugu|urdu|hinglish)\s*:)\b/i.test(q) ||
      /\b(?:hindi|english|spanish|french|german|tamil|bengali|urdu|hinglish)\s+mein\s+(?:translate|anuvad|anuvaad|batao|likho)\b/i.test(q) ||
      /(?:अनुवाद\s+करो|अनुवाद\s+कीजिए|में\s+अनुवाद)/.test(q)) {
    return { mode: "translate", roles: ["translator", "editor"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  // 2. Drafting / letters / emails / creative writing (English, Hindi, Hinglish & short noun phrases)
  // Always handled directly with ZERO internet search or unrelated citations.
  const creativeNouns = "(?:love\\s+letter|romantic\\s+letter|cover\\s+letter|resignation\\s+letter|leave\\s+application|letter|application|email|mail|essay|speech|resume|cv|love\\s+note|note|poem|poetry|shayari|ghazal|story|dialogue|script|toast|vows|invitation|caption|post|tweet|thread|proposal|bio|apology|message|greeting|wish|wishes|card|paragraph|headline|tagline|slogan|quote|quotes|song|lyrics|dedication|monologue|haiku|sonnet|patra|khat|chitthi|sandesh|kavita|kahani|nibandh)";
  const verbDraftRe = new RegExp(`\\b(?:write|draft|compose|rewrite|proofread|polish|create|make|generate|prepare|rephrase|paraphrase|edit|craft|give\\s+me|send|suggest|pen|likho|likh\\s+do|likh\\s+kar|likh|banao|bana\\s+do|tayyar\\s+karo)\\b[\\s\\S]{0,45}\\b${creativeNouns}\\b`, "iu");
  const nounLeadDraftRe = new RegExp(`^(?:a|an|ek|one|short|long|sweet|cute|romantic|love|heartfelt|emotional|deep|formal|informal|professional|polite|friendly|funny|warm|touching|sincere|persuasive|birthday|anniversary|farewell|thank[- ]you|leave|resignation|apology|cover|business|sales|simple|best)\\s+(?:[\\p{L}-]+\\s+){0,3}${creativeNouns}\\b`, "iu");
  const genericCreativeRe = /\b(?:write|draft|compose|say|tell\s+me)\s+(?:me\s+)?something\s+(?:romantic|sweet|cute|loving|emotional|poetic|funny|inspiring|motivational|formal|polite|kind|heartfelt|professional)\b/i;
  const hiDraftRe = /(?:पत्र|खत|ख़त|चिट्ठी|संदेश|ईमेल|निबंध|कहानी|कविता|शायरी|भाषण|प्रार्थना\s+पत्र|आवेदन\s+पत्र|बधाई|शुभकामना|रोमांटिक\s*(?:पत्र|लेटर|मैसेज|संदेश|कविता|शायरी)|प्यार\s*भरा\s*(?:पत्र|खत|संदेश|मैसेज))/;
  const hiDraftVerb = /(?:लिखो|लिखिए|लिख\s+दो|लिख\s+कर\s+दो|बनाओ|बना\s+दो|तैयार\s+करो)/;
  const hinglishDraftRe = /\b(?:ke\s+liye|k\s+liye|ko)\b[\s\S]{0,45}\b(?:romantic|love|pyar|pyaar|dil|formal|polite|birthday|anniversary|sorry|apology|leave|letter|mail|email|message|msg|poem|shayari|story|patra|khat|chitthi|sandesh|kavita|kahani)\b/i;
  const isDrafting =
    verbDraftRe.test(q) ||
    nounLeadDraftRe.test(q) ||
    genericCreativeRe.test(q) ||
    (hiDraftRe.test(q) && (hiDraftVerb.test(q) || q.length <= 120)) ||
    hinglishDraftRe.test(q);
  if (isDrafting) {
    return { mode: "writing", roles: ["writing", "editor", "quality"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  // 3. Dictionary / vocabulary definition (handled cleanly without noisy encyclopedic citations)
  if (/^(?:define|meaning\s+of|synonym|antonym|pronunciation\s+of)\b/i.test(q) ||
      /(?:का\s+(?:अर्थ|मतलब)|पर्यायवाची|विलोम)/.test(q)) {
    return { mode: "dictionary", roles: ["linguist", "editor"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  // 4. Software engineering / code / debugging / architecture
  const isCoding = /\b(?:code|function|class|script|api|sql|query|regex|bug|debug|error|exception|stack\s*trace|refactor|compile|deploy|docker|kubernetes|typescript|javascript|python|rust|golang|react|html|css|database|postgresql|sqlite|redis|algorithm|complexity|git|ci\/cd)\b/i.test(q) ||
    /```/.test(q);
  if (isCoding) {
    return {
      mode: "coding",
      roles: ["engineering", "debugger", "verification"],
      needsLiveWeb: analysis.isTemporal,
      needsVision: hasImages,
      needsDocs: hasDocs,
    };
  }

  // 5. Multi-step planning / team coordination / project strategy
  const isPlanning = /\b(?:roadmap|plan\s+a|project\s+plan|architecture|migration\s+plan|strategy|milestone|checklist|workflow|design\s+system|launch\s+plan|budget\s+plan)\b/i.test(q) ||
    /(?:योजना\s+बनाओ|रोडमैप|रणनीति)/.test(q);
  if (isPlanning) {
    return { mode: "team", roles: ["coordinator", "strategy", "optimization", "quality"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  // 6. Ordinary conversation, greetings, jokes, brainstorming, advice, personal chat -> NO web search
  // Check BEFORE temporal/research so "Hello, how are you doing today?" never triggers news search!
  const isNewsOrWeatherExplicit = /\b(?:news|headlines|breaking|weather|forecast|temperature|score|election|stock|price|paper|study|journal|doi|arxiv|sources?|citations?)\b/i.test(q) ||
    /(?:ताज़ा|ताजा|समाचार|खबर|ख़बर|न्यूज़|मौसम|तापमान|शोध|अध्ययन)/.test(q);
  const isConversational = !isNewsOrWeatherExplicit && (
    /^(?:hi|hello|hey|namaste|good\s+(?:morning|afternoon|evening|night)|thanks|thank\s+you|bye|ok|okay|nice|cool|great|wow|sorry|please|yes|no|sure|tell\s+me\s+a\s+joke|joke|how\s+are\s+you(?:\s+doing(?:\s+today)?)?|who\s+are\s+you|what\s+can\s+you\s+do|नमस्ते|हैलो|हाय|धन्यवाद|शुक्रिया|अलविदा|कैसे\s+हो|आप\s+कैसे\s+हैं)(?:[,!\s]+(?:how\s+are\s+you(?:\s+doing(?:\s+today)?)?|today|friend|there|axiom|everyone|team|आप\s+कैसे\s+हैं))?[!.,?\s]*$/iu.test(q) ||
    /\b(?:i\s+feel|i\s+am\s+feeling|i\s+miss|i\s+love|my\s+(?:wife|husband|girlfriend|boyfriend|daughter|son|mom|dad|mother|father|friend|partner|crush|boss)|give\s+me\s+ideas|brainstorm|help\s+me\s+decide|what\s+should\s+i|how\s+should\s+i|advice|motivate\s+me|cheer\s+me\s+up|roast\s+me)\b/i.test(q)
  );
  if (isConversational) {
    return { mode: "quick", roles: ["coordinator"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  // 7. Explicit live research / current affairs / weather / academic / source-verification queries
  const wantsSources = /\b(?:with\s+sources|cite\s+sources|citations?|according\s+to|fact[- ]check|verify\s+(?:this|that|if|whether)|latest\s+news|breaking\s+news|current\s+affairs)\b/i.test(q) ||
    /(?:स्रोत\s+सहित|ताज़ा|ताजा|समाचार|खबर|ख़बर|न्यूज़)/.test(q);
  if (analysis.isAcademic || analysis.isTemporal || analysis.isWeatherLike || wantsSources) {
    return {
      mode: "research",
      roles: ["research", "evidence_checker", "analyst"],
      needsLiveWeb: !hasImages,
      needsVision: hasImages,
      needsDocs: hasDocs,
    };
  }

  // 8. Clear factual / educational knowledge questions (allow live grounding ONLY when structured like a knowledge query)
  const isEducation = /\b(?:teach\s+me|step\s+by\s+step|explain\s+(?:like|simply|how)|homework|practice\s+problems|quiz\s+me|derive|prove|difference\s+between|how\s+does\s+.+\s+work)\b/i.test(q) ||
    /(?:आसान\s+भाषा\s+में|उदाहरण\s+सहित|समझाइए|समझाओ|कैसे\s+काम\s+करता)/.test(q);
  if (isEducation) {
    return { mode: "education", roles: ["education", "evidence_checker"], needsLiveWeb: false, needsVision: hasImages, needsDocs: hasDocs };
  }

  const isFactualLookup = !hasDocs && !hasImages && !analysis.isCodeTransform && (
    /^(?:who\s+(?:is|was|are|were|invented|discovered|founded|wrote)|what\s+(?:is|was|are|were)\s+(?:the\s+)?(?:capital|population|area|currency|gdp|ceo|president|prime\s+minister|height|length|distance|founder|creator|meaning|history|definition)|where\s+(?:is|was|are)|when\s+(?:did|was|is)|capital\s+of|population\s+of|history\s+of|biography\s+of|overview\s+of)\b/i.test(q) ||
    /(?:की\s+राजधानी|का\s+इतिहास|की\s+जनसंख्या|कौन\s+(?:है|हैं|थे|था)|कहाँ\s+(?:है|स्थित)|कब\s+(?:हुआ|बना|शुरू))/.test(q) ||
    /(?:என்றால்\s+என்ன|தலைநகரம்|எங்கே\s+உள்ளது|யார்)/.test(q) ||
    /(?:কাকে\s+বলে|রাজধানী|কোথায়|কে\s+ছিলেন)/.test(q) ||
    /^(?:wiki|wikipedia):\s*/i.test(q)
  );
  if (isFactualLookup) {
    return { mode: "quick", roles: ["coordinator", "research"], needsLiveWeb: true, needsVision: hasImages, needsDocs: hasDocs };
  }

  // Default: NEVER perform unnecessary internet research for ambiguous/ordinary/creative prompts.
  return {
    mode: hasDocs ? "research" : "quick",
    roles: hasImages ? ["coordinator", "vision"] : hasDocs ? ["research", "analyst"] : ["coordinator"],
    needsLiveWeb: false,
    needsVision: hasImages,
    needsDocs: hasDocs,
  };
}

const stripXml = (s: string) =>
  String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#0*39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => { const cp = Number(n); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ""; })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { const cp = parseInt(h, 16); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ""; })
    .replace(/\s+/g, " ")
    .trim();

const UA = "AXIOM-Intelligence/2.0 (+https://github.com/pawansatoshi/AXIOM)";

async function fetchJson(url: string, timeoutMs = 6500): Promise<any> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function reconstructAbstract(inv: unknown): string {
  if (!inv || typeof inv !== "object") return "";
  const pairs: [number, string][] = [];
  for (const [word, positions] of Object.entries(inv as Record<string, unknown>)) {
    if (!Array.isArray(positions)) continue;
    for (const p of positions) {
      if (typeof p === "number" && p >= 0 && p < 160) pairs.push([p, word]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.slice(0, 90).map((p) => p[1]).join(" ").trim();
}

function isSafeHttpsUrl(u: string): boolean {
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function scoreEvidence(item: Omit<EvidenceItem, "score">, analysis: QueryAnalysis): number {
  const hayTitle = item.title.toLowerCase().normalize("NFKC");
  const hayBody = `${hayTitle} ${item.snippet.toLowerCase().normalize("NFKC")}`;
  if (!analysis.terms.length) return 0;

  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const termMatches = (hay: string, term: string): boolean => {
    if (term.length <= 4 && /^[a-z0-9]+$/i.test(term)) {
      return new RegExp(`(?:^|[^a-z0-9])${esc(term)}(?:$|[^a-z0-9])`, "i").test(hay);
    }
    return hay.includes(term);
  };

  let matched = 0;
  let titleHits = 0;
  for (const term of analysis.terms) {
    if (termMatches(hayBody, term)) {
      matched++;
      if (termMatches(hayTitle, term)) titleHits++;
    } else if (term.length >= 6) {
      const stem = term.slice(0, Math.min(term.length - 1, 6));
      if (hayBody.includes(stem)) {
        matched += 0.6;
        if (hayTitle.includes(stem)) titleHits += 0.45;
      }
    }
  }

  // Exact cleaned phrase boost & exact entity-title match boost
  const cleanLow = analysis.cleanQuery.toLowerCase().normalize("NFKC");
  const phraseBoost = cleanLow.length >= 4 && hayBody.includes(cleanLow) ? 0.25 : 0;
  const exactTitleBoost = hayTitle.length >= 4 && (hayTitle === cleanLow || analysis.terms.includes(hayTitle)) ? 0.28 : 0;

  // Source-specific structural adjustments (never domain hardcoding)
  const termCount = analysis.terms.length;
  const coverage = matched / Math.max(1, termCount);
  const titleRatio = titleHits / Math.max(1, termCount);
  let score = coverage * 0.62 + titleRatio * 0.32 + phraseBoost + exactTitleBoost;

  // Weather & explicit live feeds returned from direct geocoding/RSS match the request intent
  if (item.source_id === "weather" && analysis.isWeatherLike) return Math.min(1, Math.max(score, 0.92));
  if (item.source_id === "news" && analysis.isTemporal && matched >= 1) score += 0.16;
  if (item.lang === analysis.lang) score += 0.04;

  // Strict anti-noise gates to eliminate tangential/unrelated matches (e.g., stray word in a huge article)
  if (matched < Math.min(1, termCount)) return 0;
  if (item.source_id !== "news" && termCount >= 2 && coverage < 0.5) return 0;
  if (item.source_id === "wikipedia" && titleHits === 0 && phraseBoost === 0 && coverage < 0.75) return 0;
  if (item.source_id === "wikidata" && item.snippet.length < 8) score *= 0.6;

  return Math.min(1, Number(score.toFixed(3)));
}

async function fetchWikipedia(query: string, lang: string): Promise<Omit<EvidenceItem, "score">[]> {
  const wikiLang = SUPPORTED_WIKI_LANGS.has(lang) ? lang : "en";
  const host = `https://${wikiLang}.wikipedia.org`;
  const sr = await fetchJson(`${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&utf8=1&format=json`);
  const hits: any[] = Array.isArray(sr?.query?.search) ? sr.query.search : [];
  if (!hits.length) return [];

  const out: Omit<EvidenceItem, "score">[] = [];
  const topTitle = String(hits[0]?.title || "");
  if (topTitle) {
    try {
      const sum = await fetchJson(`${host}/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`);
      const extract = String(sum?.extract || "").trim();
      const url = String(sum?.content_urls?.desktop?.page || `${host}/wiki/${encodeURIComponent(topTitle.replace(/ /g, "_"))}`);
      if (extract && isSafeHttpsUrl(url)) {
        out.push({
          source_id: "wikipedia",
          source_name: `${wikiLang.toUpperCase()} Wikipedia`,
          title: String(sum?.title || topTitle),
          snippet: extract.slice(0, 900),
          url,
          lang: wikiLang,
          published_at: sum?.timestamp ? String(sum.timestamp) : undefined,
        });
      }
    } catch { /* fall back to search snippet below */ }
  }

  for (const h of hits.slice(out.length ? 1 : 0, 3)) {
    const title = String(h?.title || "").trim();
    const snippet = stripXml(String(h?.snippet || "")).slice(0, 400);
    const url = `${host}/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
    if (title && snippet && isSafeHttpsUrl(url)) {
      out.push({
        source_id: "wikipedia",
        source_name: `${wikiLang.toUpperCase()} Wikipedia`,
        title,
        snippet,
        url,
        lang: wikiLang,
        published_at: h?.timestamp ? String(h.timestamp) : undefined,
      });
    }
  }
  return out;
}

async function fetchWikidata(query: string, lang: string): Promise<Omit<EvidenceItem, "score">[]> {
  const wdLang = SUPPORTED_WIKI_LANGS.has(lang) ? lang : "en";
  const data = await fetchJson(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=${encodeURIComponent(wdLang)}&uselang=${encodeURIComponent(wdLang)}&limit=3&format=json`);
  const items: any[] = Array.isArray(data?.search) ? data.search : [];
  return items
    .map((it) => {
      const label = String(it?.label || it?.title || "").trim();
      const desc = String(it?.description || "").trim();
      const url = String(it?.concepturi || (it?.id ? `https://www.wikidata.org/wiki/${it.id}` : "")).replace(/^http:\/\//, "https://");
      return {
        source_id: "wikidata" as const,
        source_name: "Wikidata",
        title: label,
        snippet: desc ? `${label} — ${desc}.` : label,
        url,
        lang: wdLang,
      };
    })
    .filter((x) => x.title && x.snippet && isSafeHttpsUrl(x.url));
}

async function fetchOpenAlex(query: string): Promise<Omit<EvidenceItem, "score">[]> {
  const data = await fetchJson(`https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=3&sort=relevance_score:desc`);
  const items: any[] = Array.isArray(data?.results) ? data.results : [];
  return items
    .map((it) => {
      const title = String(it?.display_name || it?.title || "").trim();
      const year = it?.publication_year ? String(it.publication_year) : "";
      const venue = String(it?.primary_location?.source?.display_name || "OpenAlex");
      const authors = Array.isArray(it?.authorships)
        ? it.authorships.slice(0, 3).map((a: any) => a?.author?.display_name).filter(Boolean).join(", ")
        : "";
      const abs = reconstructAbstract(it?.abstract_inverted_index);
      const url = String(it?.doi || it?.primary_location?.landing_page_url || it?.id || "").replace(/^http:\/\//, "https://");
      const parts = [abs || `${authors ? `${authors}. ` : ""}${venue}${year ? ` (${year})` : ""}.`];
      if (it?.cited_by_count > 0) parts.push(`Cited by ${it.cited_by_count}.`);
      return {
        source_id: "openalex" as const,
        source_name: venue,
        title,
        snippet: parts.join(" ").slice(0, 650),
        url,
        lang: "en",
        published_at: year || undefined,
      };
    })
    .filter((x) => x.title && isSafeHttpsUrl(x.url));
}

async function fetchCrossref(query: string): Promise<Omit<EvidenceItem, "score">[]> {
  const data = await fetchJson(`https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=3`);
  const items: any[] = Array.isArray(data?.message?.items) ? data.message.items : [];
  return items
    .map((it) => {
      const title = String((it.title && it.title[0]) || "").trim();
      const authors = Array.isArray(it.author)
        ? it.author.slice(0, 3).map((a: any) => [a.given, a.family].filter(Boolean).join(" ")).join(", ")
        : "";
      const year = String(it.issued?.["date-parts"]?.[0]?.[0] || "");
      const venue = String((it["container-title"] && it["container-title"][0]) || "Crossref");
      const url = String(it.URL || (it.DOI ? `https://doi.org/${it.DOI}` : "")).replace(/^http:\/\//, "https://");
      return {
        source_id: "crossref" as const,
        source_name: venue,
        title,
        snippet: `${authors ? `${authors} — ` : ""}${venue}${year ? ` (${year})` : ""}.`,
        url,
        lang: "en",
        published_at: year || undefined,
      };
    })
    .filter((x) => x.title && isSafeHttpsUrl(x.url));
}

async function fetchNews(query: string, lang: string): Promise<Omit<EvidenceItem, "score">[]> {
  const loc = NEWS_LOCALES[lang] ?? NEWS_LOCALES.en!;
  const url = query
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${loc.hl}&gl=${loc.gl}&ceid=${loc.ceid}`
    : `https://news.google.com/rss?hl=${loc.hl}&gl=${loc.gl}&ceid=${loc.ceid}`;
  const res = await fetch(url, {
    headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": UA },
    signal: AbortSignal.timeout(6500),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const items: Omit<EvidenceItem, "score">[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) && items.length < 4) {
    const block = m[1] || "";
    const title = stripXml((/<title>([\s\S]*?)<\/title>/.exec(block)?.[1]) ?? "");
    const link = stripXml((/<link>([\s\S]*?)<\/link>/.exec(block)?.[1]) ?? "");
    const pubDate = stripXml((/<pubDate>([\s\S]*?)<\/pubDate>/.exec(block)?.[1]) ?? "");
    const source = stripXml((/<source[^>]*>([\s\S]*?)<\/source>/.exec(block)?.[1]) ?? "Google News");
    if (title && isSafeHttpsUrl(link)) {
      items.push({
        source_id: "news",
        source_name: source,
        title,
        snippet: `${source}${pubDate ? ` (${pubDate})` : ""}: ${title}`,
        url: link,
        lang,
        published_at: pubDate || undefined,
      });
    }
  }
  return items;
}

async function fetchWeather(city: string, lang: string): Promise<Omit<EvidenceItem, "score">[]> {
  if (!city) return [];
  const apiLang = SUPPORTED_WIKI_LANGS.has(lang) ? lang : "en";
  const geo = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=${apiLang}&format=json`);
  const place = geo?.results?.[0];
  if (!place) return [];
  const wx = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&timezone=auto`);
  const cur = wx?.current;
  if (!cur) return [];
  const name = String(place.name || city);
  const country = String(place.country || "");
  const time = String(cur.time || new Date().toISOString());
  const snippet = lang === "hi"
    ? `${name}${country ? `, ${country}` : ""} का लाइव मौसम (${time}): तापमान ${cur.temperature_2m}°C (महसूस ${cur.apparent_temperature}°C), नमी ${cur.relative_humidity_2m}%, हवा ${cur.wind_speed_10m} km/h।`
    : `Live weather in ${name}${country ? `, ${country}` : ""} (${time}): ${cur.temperature_2m}°C (feels like ${cur.apparent_temperature}°C), humidity ${cur.relative_humidity_2m}%, wind ${cur.wind_speed_10m} km/h.`;
  return [{
    source_id: "weather",
    source_name: "Open-Meteo",
    title: `Weather — ${name}${country ? `, ${country}` : ""}`,
    snippet,
    url: "https://open-meteo.com/",
    lang: apiLang,
    published_at: time,
  }];
}

async function fetchGitHubRepos(query: string): Promise<Omit<EvidenceItem, "score">[]> {
  const data = await fetchJson(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=3`);
  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((r) => {
      const fullName = String(r?.full_name || "").trim();
      const desc = String(r?.description || "").trim();
      const stars = Number(r?.stargazers_count || 0);
      const language = String(r?.language || "");
      const url = String(r?.html_url || "");
      return {
        source_id: "github" as const,
        source_name: "GitHub",
        title: fullName,
        snippet: `${desc ? `${desc} ` : ""}${language ? `[${language}] ` : ""}★ ${stars.toLocaleString("en-US")}.`.trim(),
        url,
        lang: "en",
        published_at: r?.pushed_at ? String(r.pushed_at) : undefined,
      };
    })
    .filter((x) => x.title && isSafeHttpsUrl(x.url));
}

export function buildGroundingContext(evidence: EvidenceItem[], maxChars = 6000): string {
  if (!evidence.length) return "";
  const lines: string[] = [];
  let total = 0;
  for (let i = 0; i < evidence.length; i++) {
    const e = evidence[i]!;
    const block = `[${i + 1}] ${e.title} (${e.source_name}${e.published_at ? `, ${e.published_at}` : ""})\nURL: ${e.url}\n${e.snippet}`;
    if (total + block.length > maxChars && lines.length > 0) break;
    lines.push(block);
    total += block.length + 2;
  }
  return lines.join("\n\n");
}

export function composeExtractiveAnswer(evidence: EvidenceItem[], analysis: QueryAnalysis): string {
  if (!evidence.length) return "";
  const lead = evidence[0]!;
  if (lead.source_id === "weather") {
    return lead.snippet;
  }
  if (lead.source_id === "news" && analysis.isTemporal) {
    const heading = analysis.lang === "hi"
      ? `ताज़ा स्रोत (${analysis.cleanQuery}):`
      : `Recent live coverage (${analysis.cleanQuery}):`;
    const items = evidence.slice(0, 4).map((e, i) => `${i + 1}. **${e.title}** — *${e.source_name}*${e.published_at ? ` (${e.published_at})` : ""}`);
    return `${heading}\n\n${items.join("\n")}`;
  }
const clipWord = (s: string, max: number) => {
    const clean = String(s || "").trim();
    if (clean.length <= max) return clean;
    const cut = clean.slice(0, max);
    const sp = cut.lastIndexOf(" ");
    return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[.,;:\s-]+$/, "")}…`;
  };
  if (lead.source_id === "openalex" || lead.source_id === "crossref") {
    const items = evidence.slice(0, 4).map((e, i) => `${i + 1}. **${e.title}**${e.published_at ? ` (${e.published_at})` : ""} · *${e.source_name}*\n   ${clipWord(e.snippet, 260)}`);
    return `Relevant research literature for **${analysis.cleanQuery}**:\n\n${items.join("\n\n")}`;
  }

  // Synthesize primary encyclopedic evidence + distinct secondary highlights
  const parts: string[] = [`**${lead.title}**\n\n${lead.snippet}`];
  const extras = evidence
    .slice(1, 3)
    .filter((e) => e.url !== lead.url && e.snippet.length > 20 && !lead.snippet.toLowerCase().includes(e.snippet.toLowerCase().slice(0, 40)));
  if (extras.length) {
    const relatedLabel = analysis.lang === "hi" ? "अतिरिक्त संदर्भ:" : "Related evidence:";
    parts.push(`${relatedLabel}\n${extras.map((e) => `- **${e.title}** (*${e.source_name}*): ${clipWord(e.snippet, 240)}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

function deriveIntentLabel(evidence: EvidenceItem[], analysis: QueryAnalysis): RetrievalResult["intent"] {
  if (!evidence.length) return "none";
  const ids = new Set(evidence.map((e) => e.source_id));
  if (ids.has("weather") && analysis.isWeatherLike) return "weather";
  if (ids.has("news") && analysis.isTemporal && ids.size === 1) return "news";
  if ((ids.has("openalex") || ids.has("crossref")) && analysis.isAcademic && !ids.has("wikipedia")) return "paper";
  if (ids.size > 1) return "multi";
  return "factual";
}

export async function retrieveEvidence(
  db: D1Database,
  rawQuery: string,
  opts: { mode?: string; forceFresh?: boolean } = {},
): Promise<RetrievalResult> {
  const mode = opts.mode || "quick";
  const fetchedAt = new Date().toISOString();
  const analysis = analyzeQuery(rawQuery, mode);
  const sources = planSources(analysis, mode);
  if (!sources.length) {
    return {
      ok: false, intent: "none", lang: analysis.lang, cached: false, fetched_at: fetchedAt,
      sources_queried: [], sources_hit: [], confidence: 0, evidence: [], grounding_context: "", answer: "", citations: [],
    };
  }

  // Bump cache key to v3 so any stale pre-fix entries are never served again.
  const cacheKey = `v3:${mode}:${analysis.lang}:${sources.join(",")}:${analysis.cleanQuery.toLowerCase()}`;
  const ttlMs = analysis.isTemporal ? 10 * 60_000 : analysis.isWeatherLike ? 15 * 60_000 : 12 * 60 * 60_000;

  if (!opts.forceFresh) {
    try {
      const cached = await db.prepare("SELECT payload, fetched_at, expires_at FROM ws_research_cache WHERE key=?").bind(cacheKey).first<{ payload: string; fetched_at: number; expires_at: number }>();
      if (cached && cached.expires_at > Date.now()) {
        const parsed = JSON.parse(cached.payload) as RetrievalResult;
        return { ...parsed, cached: true, fetched_at: new Date(cached.fetched_at).toISOString() };
      }
    } catch { /* cache optional */ }
  }

  const runAdapter = async (sid: SourceId): Promise<Omit<EvidenceItem, "score">[]> => {
    switch (sid) {
      case "wikipedia": {
        const primary = await fetchWikipedia(analysis.cleanQuery, analysis.lang).catch(() => []);
        if (primary.length || analysis.lang === "en") return primary;
        // Automatic cross-lingual fallback when non-English edition has no article
        return fetchWikipedia(analysis.cleanQuery, "en").catch(() => []);
      }
      case "wikidata":
        return fetchWikidata(analysis.cleanQuery, analysis.lang).catch(() => []);
      case "openalex":
        return fetchOpenAlex(analysis.cleanQuery).catch(() => []);
      case "crossref":
        return fetchCrossref(analysis.cleanQuery).catch(() => []);
      case "news":
        return fetchNews(analysis.cleanQuery, analysis.lang).catch(() => []);
      case "weather":
        return fetchWeather(analysis.locationHint, analysis.lang).catch(() => []);
      case "github":
        return fetchGitHubRepos(analysis.cleanQuery).catch(() => []);
    }
  };

  const settled = await Promise.allSettled(sources.map((s) => runAdapter(s)));
  const rawItems: Omit<EvidenceItem, "score">[] = [];
  for (const res of settled) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      rawItems.push(...res.value);
    }
  }

  // Score, deduplicate by canonical URL, and filter low-confidence noise strictly.
  const MIN_SCORE = analysis.isTemporal || analysis.isWeatherLike ? 0.42 : 0.5;
  const seenUrls = new Set<string>();
  const ranked: EvidenceItem[] = [];
  for (const item of rawItems) {
    const canon = item.url.replace(/#.*$/, "");
    if (seenUrls.has(canon)) continue;
    const score = scoreEvidence(item, analysis);
    if (score < MIN_SCORE) continue;
    seenUrls.add(canon);
    ranked.push({ ...item, score });
  }
  ranked.sort((a, b) => b.score - a.score);

  const topEvidence = ranked.slice(0, 3);
  const sourcesHit = Array.from(new Set(topEvidence.map((e) => e.source_id)));
  const confidence = topEvidence.length ? topEvidence[0]!.score : 0;
  const ok = topEvidence.length > 0;
  const citations: Citation[] = topEvidence.map((e) => ({
    title: e.title,
    url: e.url,
    source_name: e.source_name,
    ...(e.published_at ? { published_at: e.published_at } : {}),
  }));

  const result: RetrievalResult = {
    ok,
    intent: deriveIntentLabel(topEvidence, analysis),
    lang: analysis.lang,
    cached: false,
    fetched_at: fetchedAt,
    sources_queried: sources,
    sources_hit: sourcesHit,
    confidence,
    evidence: topEvidence,
    grounding_context: buildGroundingContext(topEvidence),
    answer: ok ? composeExtractiveAnswer(topEvidence, analysis) : "",
    citations,
  };

  if (ok) {
    try {
      const ts = Date.now();
      await db.prepare("INSERT OR REPLACE INTO ws_research_cache (key, payload, fetched_at, expires_at) VALUES (?,?,?,?)")
        .bind(cacheKey, JSON.stringify(result), ts, ts + ttlMs).run();
    } catch { /* ignore cache write error */ }
  }
  return result;
}

// Backwards-compatible wrapper used by /api/workspace/research
export async function runLiveResearch(db: D1Database, rawQuery: string, opts: { mode?: string } = {}): Promise<ResearchResult> {
  const res = await retrieveEvidence(db, rawQuery, opts);
  return {
    ok: res.ok,
    intent: res.intent,
    lang: res.lang,
    cached: res.cached,
    fetched_at: res.fetched_at,
    answer: res.answer,
    citations: res.citations,
    sources_queried: res.sources_queried,
    sources_hit: res.sources_hit,
    confidence: res.confidence,
  };
}
