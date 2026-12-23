import { AppError, type Json } from "../types";
import { day, now } from "../util";
import type { Api, Service } from "./types";

// Read-only. Channel facts come from the YouTube Data API, audience numbers from the YouTube Analytics API.
const DATA = "https://youtube.googleapis.com/youtube/v3";
const ANALYTICS = "https://youtubeanalytics.googleapis.com/v2/reports";
const qs = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const share = (n: number, total: number) => (total ? round((100 * n) / total) : 0);

export interface Range { start: string; end: string }
export function range(a: Json, days = 28): Range {
  const end = a.end ?? day();
  const start = a.start ?? day(Date.parse(end) - ((a.days ?? days) - 1) * 86400000);
  if (!(Date.parse(start) <= Date.parse(end))) throw new AppError(400, "invalid_arguments", "start and end must be real dates, with start before end");
  return { start, end };
}
export async function report(api: Api, r: Range, q: Json): Promise<Json[]> {
  const j = await api("GET", `${ANALYTICS}?${qs({ ids: "channel==MINE", startDate: r.start, endDate: r.end, ...q })}`);
  const names: string[] = (j.columnHeaders ?? []).map((h: any) => h.name);
  return (j.rows ?? []).map((row: any[]) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
}
async function channel(api: Api): Promise<any> {
  const c = (await api("GET", `${DATA}/channels?part=snippet,statistics,contentDetails&mine=true`)).items?.[0];
  if (!c) throw new AppError(404, "not_found", "The connected Google account has no YouTube channel. Reconnect YouTube and choose the account or brand account that owns the channel.");
  return c;
}
const about = (c: any) => ({
  id: c.id, title: c.snippet.title, url: c.snippet.customUrl ? `https://www.youtube.com/${c.snippet.customUrl}` : `https://www.youtube.com/channel/${c.id}`, created: c.snippet.publishedAt?.slice(0, 10),
  subscribers: c.statistics.hiddenSubscriberCount ? null : Number(c.statistics.subscriberCount), views: Number(c.statistics.viewCount), videos: Number(c.statistics.videoCount),
});
const TOTALS = "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained,subscribersLost";
const totals = async (api: Api, r: Range, filters?: string) => (await report(api, r, { metrics: TOTALS, filters }))[0] ?? {};
async function details(api: Api, ids: string[]): Promise<Map<string, any>> {
  if (!ids.length) return new Map();
  return new Map((await api("GET", `${DATA}/videos?${qs({ part: "snippet,statistics,contentDetails", id: ids.join(","), maxResults: 50 })}`)).items?.map((v: any) => [v.id, v]) ?? []);
}
function country(code: string): string {
  if (code === "ZZ") return "Unknown";
  try { return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code; } catch { return code; }
}
const sumBy = (rows: Json[], key: string) => {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r[key], (m.get(r[key]) ?? 0) + r.viewerPercentage);
  return [...m].map(([k, v]) => ({ [key]: k, percent: round(v) }));
};
const THIN = "YouTube returned no age and gender data for this period. It withholds it when there are too few signed-in viewers. Try a longer period.";

async function audience(api: Api, a: Json) {
  const r = range(a, 90), filters = a.video ? `video==${a.video}` : undefined;
  const [all, places, people, devices] = await Promise.all([
    totals(api, r, filters),
    report(api, r, { dimensions: "country", metrics: "views,estimatedMinutesWatched,averageViewDuration", sort: "-views", maxResults: 200, filters }),
    report(api, r, { dimensions: "ageGroup,gender", metrics: "viewerPercentage", sort: "gender,ageGroup", filters }),
    report(api, r, { dimensions: "deviceType", metrics: "views", sort: "-views", filters }),
  ]);
  const views = all.views ?? 0, deviceViews = devices.reduce((n, d) => n + d.views, 0);
  return {
    period: r, video: a.video, totals: all,
    countries: places.slice(0, a.limit ?? 25).map((p) => ({ code: p.country, country: country(p.country), views: p.views, percent_of_views: share(p.views, views), watch_minutes: p.estimatedMinutesWatched, average_view_seconds: p.averageViewDuration })),
    age_groups: sumBy(people, "ageGroup").sort((x: any, y: any) => (x.ageGroup < y.ageGroup ? -1 : 1)), genders: sumBy(people, "gender"),
    age_and_gender: people.map((p) => ({ age: p.ageGroup, gender: p.gender, viewer_percent: p.viewerPercentage })),
    devices: devices.map((d) => ({ device: d.deviceType, views: d.views, percent_of_views: share(d.views, deviceViews) })),
    notes: ["Source: YouTube Analytics API, live. The latest two or three days may still be incomplete.", people.length ? "Age and gender are percentages of signed-in viewers." : THIN],
  };
}
async function videos(api: Api, a: Json) {
  const r = range(a, 90);
  const rows = await report(api, r, { dimensions: "video", metrics: "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained", sort: `-${a.sort ?? "views"}`, maxResults: a.limit ?? 10 });
  const info = await details(api, rows.map((x) => x.video));
  return { period: r, videos: rows.map(({ video, ...m }) => ({ id: video, title: info.get(video)?.snippet.title ?? "(private or deleted)", published: info.get(video)?.snippet.publishedAt?.slice(0, 10), url: `https://youtu.be/${video}`, ...m, lifetime_views: Number(info.get(video)?.statistics.viewCount ?? 0) })) };
}
/** Lifetime views of the newest public uploads: the honest answer to "how many views does a video get". */
async function recent(api: Api, c: any) {
  const list = c.contentDetails?.relatedPlaylists?.uploads;
  const items = list && c.statistics.videoCount !== "0" ? (await api("GET", `${DATA}/playlistItems?${qs({ part: "contentDetails", playlistId: list, maxResults: 30 })}`)).items ?? [] : [];
  const info = await details(api, items.map((i: any) => i.contentDetails.videoId));
  const seen = [...info.values()].filter((v) => v.snippet.liveBroadcastContent === "none" && v.statistics.viewCount !== undefined).slice(0, 20).map((v) => Number(v.statistics.viewCount)).sort((x, y) => x - y);
  if (!seen.length) return null;
  const m = seen.length >> 1;
  return { videos: seen.length, average_views: Math.round(seen.reduce((x, y) => x + y, 0) / seen.length), median_views: seen.length % 2 ? seen[m]! : Math.round((seen[m - 1]! + seen[m]!) / 2), lowest: seen[0]!, highest: seen[seen.length - 1]! };
}
export async function mediaKit(api: Api, a: Json) {
  const c = await channel(api);
  const [aud, top, latest] = await Promise.all([audience(api, { ...a, limit: 10 }), videos(api, { ...a, limit: 5 }), recent(api, c)]);
  const kit = { channel: about(c), period: aud.period, totals: aud.totals, latest_uploads: latest, countries: aud.countries, age_groups: aud.age_groups, genders: aud.genders, devices: aud.devices, top_videos: top.videos, notes: aud.notes, generated: new Date(now()).toISOString() };
  return { ...kit, markdown: markdown(kit) };
}
const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-US");
export const age = (s: string) => s.replace(/^age/, "").replace(/-$/, "+");
const cell = (s: string) => s.replace(/[|\r\n]/g, " ");
function markdown(k: Json): string {
  const table = (head: string[], rows: string[][]) => (rows.length ? [`| ${head.join(" | ")} |`, `|${head.map(() => " --- ").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n") : "No data for this period.");
  return [`# ${k.channel.title}`, k.channel.url, "",
    `Subscribers: ${k.channel.subscribers === null ? "hidden" : n(k.channel.subscribers)}  `, `Lifetime views: ${n(k.channel.views)}  `, `Videos: ${n(k.channel.videos)}`, "",
    `## ${k.period.start} to ${k.period.end}`, "", `Views: ${n(k.totals.views)}  `, `Watch time: ${n(Math.round((k.totals.estimatedMinutesWatched ?? 0) / 60))} hours  `, `New subscribers: ${n(k.totals.subscribersGained)}`,
    ...(k.latest_uploads ? ["", `Views of the latest ${k.latest_uploads.videos} uploads: median ${n(k.latest_uploads.median_views)}, average ${n(k.latest_uploads.average_views)}`] : []),
    "", "## Audience countries", "", table(["Country", "Views", "Share"], k.countries.map((c: Json) => [c.country, n(c.views), `${c.percent_of_views}%`])),
    "", "## Age", "", table(["Age", "Viewers"], k.age_groups.map((g: Json) => [age(g.ageGroup), `${g.percent}%`])),
    "", "## Gender", "", table(["Gender", "Viewers"], k.genders.map((g: Json) => [g.gender, `${g.percent}%`])),
    "", "## Top videos", "", table(["Video", "Views in period"], k.top_videos.map((v: Json) => [`${v.title} (${v.url})`, n(v.views)])),
    "", ...k.notes.map((x: string) => `_${x}_`), `_Generated ${k.generated.slice(0, 16).replace("T", " ")} UTC._`].join("\n");
}

export const youtube: Service = {
  id: "youtube", label: "YouTube",
  scopes: ["https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/yt-analytics.readonly"],
  why: "Read your channel, video and audience numbers. It cannot upload, edit or delete anything.",
  account: async (api) => (await channel(api)).snippet.title,
  async check(api) {
    const c = await channel(api), r = range({}, 90);
    const [t, places, people] = await Promise.all([totals(api, r), report(api, r, { dimensions: "country", metrics: "views" }), report(api, r, { dimensions: "ageGroup,gender", metrics: "viewerPercentage" })]);
    return { channel_found: !!c.id, analytics_answered: t.views !== undefined, country_rows: places.length, age_gender_rows: people.length };
  },
  tools: {
    youtube_overview: { run: async (api, a) => { const r = range(a); const [c, t] = await Promise.all([channel(api), totals(api, r)]); return { channel: about(c), period: r, totals: t, latest_uploads: await recent(api, c) }; } },
    youtube_audience: { run: audience },
    youtube_videos: { run: videos },
    youtube_report: { run: async (api, a) => { const r = range(a); return { period: r, rows: await report(api, r, { metrics: a.metrics, dimensions: a.dimensions, filters: a.filters, sort: a.sort, maxResults: a.limit }) }; } },
    youtube_media_kit: { run: mediaKit },
  },
};
