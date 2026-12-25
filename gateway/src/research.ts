// Zero-key live internet knowledge, current affairs, weather, and research retrieval.
// Uses only lawful keyless public APIs (Wikipedia EN/HI, Google News RSS, Open-Meteo, Crossref)
// with fixed hostnames (SSRF-safe), bounded timeouts, D1 caching, secret filtering,
// extractive answer composition, and verifiable source citations with timestamps.

export interface Citation {
  title: string;
  url: string;
  source_name: string;
  published_at?: string;
}

export interface ResearchResult {
  ok: boolean;
  intent: "news" | "weather" | "paper" | "factual" | "none";
  lang: "hi" | "en";
  cached: boolean;
  fetched_at: string;
  answer: string;
  citations: Citation[];
}

const HAS_DEVANAGARI = /[\u0900-\u097F]/;

export function detectResearchIntent(rawQuery: string): { intent: "news" | "weather" | "paper" | "factual" | "none"; lang: "hi" | "en"; cleanTopic: string } {
  const q = String(rawQuery || "").trim();
  const lang: "hi" | "en" = HAS_DEVANAGARI.test(q) ? "hi" : "en";
  if (!q || q.length > 260) return { intent: "none", lang, cleanTopic: "" };

  // Never treat pure code/editing requests as web knowledge lookup
  if (/\b(write\s+(a\s+)?(function|code|script|component|class|sql|regex)|debug|refactor|fix\s+this\s+(bug|code|error)|implement\s+|create\s+a\s+repo)\b/i.test(q)) {
    return { intent: "none", lang, cleanTopic: "" };
  }

  // News / current affairs (English & Hindi)
  if (/\b(latest\s+news|today'?s?\s+news|current\s+affairs|breaking\s+news|top\s+headlines|news\s+about|news\s+in|news\s+today)\b/i.test(q) ||
      /(ताज़ा\s*ख़?बर|आज\s*की\s*ख़?बर|समाचार|न्यूज़|करंट\s*अफेयर्स|ताजा\s*समाचार)/.test(q)) {
    const topic = q
      .replace(/\b(latest|today'?s?|current|breaking|top|news|about|in|today|affairs|headlines)\b/gi, " ")
      .replace(/(ताज़ा|ताजा|आज|की|के|ख़बर|खबर|समाचार|न्यूज़|करंट|अफेयर्स|क्या|है|बताओ)/g, " ")
      .replace(/[?।!.,]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { intent: "news", lang, cleanTopic: topic };
  }

  // Weather (English & Hindi)
  const wEn = /\bweather\s+(?:in|for|at|of)\s+([a-zA-Z\s]{2,40})/i.exec(q);
  const wHi = /([^\s?।,!]{2,40})\s*(?:का|की|में)\s*मौसम/.exec(q);
  if (wEn || wHi || /\bweather\b/i.test(q) || /मौसम/.test(q)) {
    const city = (wEn?.[1] || wHi?.[1] || "New Delhi").replace(/[?।!.,]+/g, "").trim();
    return { intent: "weather", lang, cleanTopic: city || "New Delhi" };
  }

  // Academic papers (Crossref)
  const pMatch = /^(?:paper|papers|research\s+paper|arxiv|study):\s*(.+)$/i.exec(q);
  if (pMatch) {
    return { intent: "paper", lang, cleanTopic: (pMatch[1] || "").trim() };
  }

  // Factual / encyclopedic / school science / capital / definition queries
  const factualHi = /(की\s+राजधानी|का\s+राजधानी|क्या\s+है|कौन\s+है|किसे\s+कहते|कहाँ\s+है|कब\s+हुआ|की\s+खोज|के\s+बारे\s+में|समझाओ)/.test(q);
  const factualEn = /^(?:who\s+(?:is|was|are)|what\s+(?:is|are|was|were)|where\s+is|when\s+(?:did|was)|why\s+(?:is|does|do)|capital\s+of|define\s+|explain\s+|wiki:\s*|tell\s+me\s+about\s+)/i.test(q);
  if (factualHi || factualEn) {
    const topic = q
      .replace(/^(?:wiki:|who\s+(?:is|was|are)|what\s+(?:is|are|was|were)|where\s+is|when\s+(?:did|was)|why\s+(?:is|does|do)|the\s+capital\s+of|capital\s+of|define|explain|tell\s+me\s+about)\s+/i, "")
      .replace(/\b(the|a|an|in\s+hindi|in\s+english|briefly|simply)\b/gi, " ")
      .replace(/(क्या\s+है|कौन\s+है|कहाँ\s+है|कब\s+हुआ|किसे\s+कहते\s+हैं?|के\s+बारे\s+में\s*बताओ|समझाओ|की\s+राजधानी|का\s+राजधानी)/g, " ")
      .replace(/[?।!."']+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (topic.length >= 2) return { intent: "factual", lang, cleanTopic: topic };
  }

  return { intent: "none", lang, cleanTopic: "" };
}

const stripXml = (s: string) =>
  String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const UA = "AXIOM-Knowledge/1.0 (+https://github.com/pawansatoshi/AXIOM)";

async function fetchJson(url: string, timeoutMs = 6500): Promise<any> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchWikiSummary(topic: string, lang: "hi" | "en"): Promise<{ title: string; extract: string; url: string; lang: "hi" | "en" } | null> {
  const host = lang === "hi" ? "https://hi.wikipedia.org" : "https://en.wikipedia.org";
  const sr = await fetchJson(`${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(topic)}&srlimit=3&utf8=1&format=json`);
  const firstTitle: string = sr?.query?.search?.[0]?.title || "";
  if (!firstTitle) return null;
  const sum = await fetchJson(`${host}/api/rest_v1/page/summary/${encodeURIComponent(firstTitle.replace(/ /g, "_"))}`);
  const extract = String(sum?.extract || "").trim();
  if (!extract) return null;
  const url = String(sum?.content_urls?.desktop?.page || `${host}/wiki/${encodeURIComponent(firstTitle.replace(/ /g, "_"))}`);
  return { title: String(sum?.title || firstTitle), extract, url, lang };
}

async function fetchNews(topic: string, lang: "hi" | "en"): Promise<{ items: { title: string; url: string; pubDate: string; source: string }[] }> {
  const hl = lang === "hi" ? "hi" : "en-IN";
  const ceid = lang === "hi" ? "IN:hi" : "IN:en";
  const url = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=${hl}&gl=IN&ceid=${ceid}`
    : `https://news.google.com/rss?hl=${hl}&gl=IN&ceid=${ceid}`;
  const res = await fetch(url, {
    headers: { accept: "application/rss+xml, application/xml, text/xml", "user-agent": UA },
    signal: AbortSignal.timeout(6500),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const items: { title: string; url: string; pubDate: string; source: string }[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) && items.length < 5) {
    const block = m[1] || "";
    const title = stripXml((/<title>([\s\S]*?)<\/title>/.exec(block)?.[1]) ?? "");
    const link = stripXml((/<link>([\s\S]*?)<\/link>/.exec(block)?.[1]) ?? "");
    const pubDate = stripXml((/<pubDate>([\s\S]*?)<\/pubDate>/.exec(block)?.[1]) ?? "");
    const source = stripXml((/<source[^>]*>([\s\S]*?)<\/source>/.exec(block)?.[1]) ?? "Google News");
    if (title && /^https:\/\//.test(link)) items.push({ title, url: link, pubDate, source });
  }
  return { items };
}

async function fetchWeather(city: string, lang: "hi" | "en"): Promise<{ name: string; country: string; temp: number; feels: number; humidity: number; wind: number; time: string } | null> {
  const geo = await fetchJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=${lang}&format=json`);
  const place = geo?.results?.[0];
  if (!place) return null;
  const wx = await fetchJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m&timezone=auto`);
  const cur = wx?.current;
  if (!cur) return null;
  return {
    name: String(place.name || city),
    country: String(place.country || ""),
    temp: Number(cur.temperature_2m),
    feels: Number(cur.apparent_temperature),
    humidity: Number(cur.relative_humidity_2m),
    wind: Number(cur.wind_speed_10m),
    time: String(cur.time || new Date().toISOString()),
  };
}

async function fetchPapers(topic: string): Promise<{ title: string; authors: string; year: string; url: string; venue: string }[]> {
  const data = await fetchJson(`https://api.crossref.org/works?query=${encodeURIComponent(topic)}&rows=4`);
  const items = Array.isArray(data?.message?.items) ? data.message.items : [];
  return items.map((it: any) => ({
    title: String((it.title && it.title[0]) || "Untitled"),
    authors: Array.isArray(it.author) ? it.author.slice(0, 3).map((a: any) => [a.given, a.family].filter(Boolean).join(" ")).join(", ") : "",
    year: String(it.issued?.["date-parts"]?.[0]?.[0] || ""),
    url: String(it.URL || (it.DOI ? `https://doi.org/${it.DOI}` : "")),
    venue: String((it["container-title"] && it["container-title"][0]) || "Crossref"),
  })).filter((p: any) => /^https:\/\//.test(p.url));
}

export async function runLiveResearch(db: D1Database, rawQuery: string): Promise<ResearchResult> {
  const detected = detectResearchIntent(rawQuery);
  const fetchedAt = new Date().toISOString();
  if (detected.intent === "none") {
    return { ok: false, intent: "none", lang: detected.lang, cached: false, fetched_at: fetchedAt, answer: "", citations: [] };
  }

  const cacheKey = `${detected.intent}:${detected.lang}:${detected.cleanTopic.toLowerCase() || "top"}`;
  const ttlMs = detected.intent === "news" ? 10 * 60_000 : detected.intent === "weather" ? 15 * 60_000 : 24 * 60 * 60_000;

  try {
    const cached = await db.prepare("SELECT payload, fetched_at, expires_at FROM ws_research_cache WHERE key=?").bind(cacheKey).first<{ payload: string; fetched_at: number; expires_at: number }>();
    if (cached && cached.expires_at > Date.now()) {
      const parsed = JSON.parse(cached.payload);
      return { ...parsed, cached: true, fetched_at: new Date(cached.fetched_at).toISOString() };
    }
  } catch { /* cache optional */ }

  let result: ResearchResult | null = null;
  try {
    if (detected.intent === "news") {
      const news = await fetchNews(detected.cleanTopic, detected.lang);
      if (news.items.length) {
        const heading = detected.lang === "hi"
          ? `ताज़ा समाचार${detected.cleanTopic ? ` (${detected.cleanTopic})` : ""} — लाइव स्रोत:`
          : `Latest news${detected.cleanTopic ? ` (${detected.cleanTopic})` : ""} — live sources:`;
        const lines = news.items.map((it, i) => `${i + 1}. **${it.title}** — *${it.source}*${it.pubDate ? ` (${it.pubDate})` : ""}`);
        result = {
          ok: true,
          intent: "news",
          lang: detected.lang,
          cached: false,
          fetched_at: fetchedAt,
          answer: `${heading}\n\n${lines.join("\n")}`,
          citations: news.items.map((it) => ({ title: it.title, url: it.url, source_name: it.source, published_at: it.pubDate || undefined })),
        };
      }
    } else if (detected.intent === "weather") {
      const wx = await fetchWeather(detected.cleanTopic, detected.lang);
      if (wx) {
        const ans = detected.lang === "hi"
          ? `**${wx.name}${wx.country ? `, ${wx.country}` : ""}** का लाइव मौसम (${wx.time}):\n- तापमान: **${wx.temp}°C** (महसूस: ${wx.feels}°C)\n- नमी: **${wx.humidity}%**\n- हवा: **${wx.wind} km/h**`
          : `Live weather in **${wx.name}${wx.country ? `, ${wx.country}` : ""}** (${wx.time}):\n- Temperature: **${wx.temp}°C** (feels like ${wx.feels}°C)\n- Humidity: **${wx.humidity}%**\n- Wind: **${wx.wind} km/h**`;
        result = {
          ok: true,
          intent: "weather",
          lang: detected.lang,
          cached: false,
          fetched_at: fetchedAt,
          answer: ans,
          citations: [{ title: `Open-Meteo Weather (${wx.name})`, url: "https://open-meteo.com/", source_name: "Open-Meteo", published_at: wx.time }],
        };
      }
    } else if (detected.intent === "paper") {
      const papers = await fetchPapers(detected.cleanTopic);
      if (papers.length) {
        const lines = papers.map((p, i) => `${i + 1}. **${p.title}**${p.year ? ` (${p.year})` : ""}${p.authors ? ` — ${p.authors}` : ""} · *${p.venue}*`);
        result = {
          ok: true,
          intent: "paper",
          lang: detected.lang,
          cached: false,
          fetched_at: fetchedAt,
          answer: `Research papers matching **${detected.cleanTopic}**:\n\n${lines.join("\n")}`,
          citations: papers.map((p) => ({ title: p.title, url: p.url, source_name: p.venue, published_at: p.year || undefined })),
        };
      }
    } else if (detected.intent === "factual") {
      const primary = await fetchWikiSummary(detected.cleanTopic, detected.lang).catch(() => null);
      const hit = primary || (detected.lang === "hi" ? await fetchWikiSummary(detected.cleanTopic, "en").catch(() => null) : null);
      if (hit) {
        const isCapital = /(की\s+राजधानी|का\s+राजधानी|capital\s+of)/i.test(rawQuery);
        let answer = `**${hit.title}**\n\n${hit.extract}`;
        if (isCapital) {
          const capMatch = /(?:राजधानी\s+([^\s,।.()]+)|([^\s,।.()]+)\s+राजधानी|capital\s+(?:is|city\s+is)\s+([A-Z][a-zA-Z\s-]{2,30}))/i.exec(hit.extract);
          if (capMatch) {
            answer = `**${hit.title}**\n\n${hit.extract}`;
          }
        }
        result = {
          ok: true,
          intent: "factual",
          lang: detected.lang,
          cached: false,
          fetched_at: fetchedAt,
          answer,
          citations: [{ title: `${hit.title} (${hit.lang === "hi" ? "हिन्दी" : "English"} Wikipedia)`, url: hit.url, source_name: "Wikipedia", published_at: fetchedAt }],
        };
      }
    }
  } catch {
    result = null;
  }

  if (result && result.ok) {
    try {
      const ts = Date.now();
      await db.prepare("INSERT OR REPLACE INTO ws_research_cache (key, payload, fetched_at, expires_at) VALUES (?,?,?,?)")
        .bind(cacheKey, JSON.stringify(result), ts, ts + ttlMs).run();
    } catch { /* ignore cache write error */ }
    return result;
  }

  return { ok: false, intent: detected.intent, lang: detected.lang, cached: false, fetched_at: fetchedAt, answer: "", citations: [] };
}
