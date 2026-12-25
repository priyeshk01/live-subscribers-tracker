// Last known count aur chat, browser me save kiye hue.
//
// Page khulte hi server ka pehla jawab aane me ek pal lagta hai.
// Us pal me "Loading…" text dikhane ke bajaye pichhli baar ka
// count aur chat turant dikh jata hai, aur backend har second
// taaza data laakar use badal deta hai. Cache sirf dikhane ke
// liye hai — asal number hamesha server se hi aata hai.

import type { api, ApiResponse } from "./api";

export type StatsData = ApiResponse<typeof api, "getStats">;
export type CurrentStats = NonNullable<StatsData["current"]>;
export type HistoryPoint = StatsData["history"][number];
export type ChatData = ApiResponse<typeof api, "getLiveChat">;
export type ChatMessage = ChatData["long"][number];
export type Downtime = StatsData["downtime"];
export type StudioStats = StatsData["studio"];

export interface CachedStats {
  current: CurrentStats;
  history: HistoryPoint[];
  downtime?: Downtime | null;
  studio?: StudioStats | null;
}

export interface CachedChat {
  long: ChatMessage[];
  short: ChatMessage[];
  polls: ChatData["polls"];
  fetched_at: string;
}

const STATS_KEY = "pmv-last-stats-v1";
const CHAT_KEY = "pmv-last-chat-v1";
// Chat ke messages kuch ghante purane ho jayein to unhe "abhi ki
// chat" jaise nahi dikhana — taaza chat aate hi waise bhi badal
// jayenge, ye sirf pehle pal ke liye hai.
const CHAT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
// Poll server par 5 minute bina update ke purana maan liya jata
// hai; cache wala poll bhi utna hi purana ho to mat dikhao.
const POLL_MAX_AGE_MS = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage band ho (private mode waghera) to cache bas nahi
    // bachega; page server data se waise hi chalta rahega.
  }
}

function parsePair(
  value: unknown,
): { horizontal: number; vertical: number } | null {
  if (!isRecord(value)) return null;
  return isCount(value.horizontal) && isCount(value.vertical)
    ? { horizontal: value.horizontal, vertical: value.vertical }
    : null;
}

export function readStatsCache(): CachedStats | null {
  const raw = readJson(STATS_KEY);
  if (!isRecord(raw) || !isRecord(raw.current)) return null;
  const c = raw.current;
  if (
    !isCount(c.subscribers) ||
    !isCount(c.views) ||
    !isCount(c.videos) ||
    typeof c.fetched_at !== "string" ||
    Number.isNaN(new Date(c.fetched_at).getTime())
  ) {
    return null;
  }
  const history: HistoryPoint[] = Array.isArray(raw.history)
    ? raw.history.filter(
        (p): p is HistoryPoint =>
          isRecord(p) &&
          typeof p.t === "string" &&
          !Number.isNaN(new Date(p.t).getTime()) &&
          isCount(p.subscribers),
      )
    : [];
  return {
    current: {
      subscribers: c.subscribers,
      views: c.views,
      videos: c.videos,
      live_views: parsePair(c.live_views),
      watching: parsePair(c.watching),
      fetched_at: c.fetched_at,
      channel_fetched_at:
        typeof c.channel_fetched_at === "string" &&
        !Number.isNaN(new Date(c.channel_fetched_at).getTime())
          ? c.channel_fetched_at
          : c.fetched_at,
    },
    history,
    downtime: parseDowntime(raw.downtime),
    studio: parseStudio(raw.studio),
  };
}

function parseStudio(value: unknown): StudioStats | null {
  if (!isRecord(value)) return null;
  if (
    !isCount(value.long_watchtime_hours) ||
    typeof value.long_views !== "string" ||
    typeof value.long_subscribers_gained !== "number" ||
    !Number.isFinite(value.long_subscribers_gained) ||
    !isCount(value.long_views_48h) ||
    typeof value.long_impressions !== "string" ||
    typeof value.processed_through !== "string"
  ) {
    return null;
  }
  return {
    // Purane cache me channel watchtime nahi hoga; tab aakhri check
    // kiye Studio numbers (25 Dec 2026) dikhao, server aate hi
    // taaza ho jayenge.
    channel_watchtime_lifetime_hours: isCount(
      value.channel_watchtime_lifetime_hours,
    )
      ? value.channel_watchtime_lifetime_hours
      : 746.7,
    channel_watchtime_28d_hours: isCount(value.channel_watchtime_28d_hours)
      ? value.channel_watchtime_28d_hours
      : 745.1,
    long_watchtime_hours: value.long_watchtime_hours,
    long_views: value.long_views,
    long_subscribers_gained: value.long_subscribers_gained,
    long_views_48h: value.long_views_48h,
    long_impressions: value.long_impressions,
    processed_through: value.processed_through,
  };
}

function parseDowntime(value: unknown): Downtime | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.back_live_at !== "string" ||
    Number.isNaN(new Date(value.back_live_at).getTime())
  ) {
    return null;
  }
  const stoppedAt =
    typeof value.stopped_at === "string" &&
    !Number.isNaN(new Date(value.stopped_at).getTime())
      ? value.stopped_at
      : null;
  return {
    stopped_at: stoppedAt,
    stopped_approx: value.stopped_approx === true,
    back_live_at: value.back_live_at,
    gap_seconds: isCount(value.gap_seconds) ? value.gap_seconds : null,
    gap_upper_bound: value.gap_upper_bound === true,
  };
}

export function writeStatsCache(cached: CachedStats): void {
  // Widget downtime nahi bhejta; uske likhne se page ka save kiya
  // downtime na ude, isliye na bheja gaya ho to purana rakho.
  const previous = readStatsCache();
  const downtime =
    cached.downtime === undefined
      ? (previous?.downtime ?? null)
      : cached.downtime;
  const studio =
    cached.studio === undefined ? (previous?.studio ?? null) : cached.studio;
  // Public copy par server kabhi sync ke samay ka purana snapshot
  // de deta hai. Us purane count ko taaze cache ke upar kabhi mat
  // likho — warna agli baar page khulte hi wahi old stat dikhta
  // hai aur taaza number cache se bhi gayab ho jata hai.
  if (
    previous &&
    new Date(previous.current.fetched_at).getTime() >
      new Date(cached.current.fetched_at).getTime()
  ) {
    writeJson(STATS_KEY, {
      current: previous.current,
      history: previous.history,
      downtime,
      studio,
    });
    return;
  }
  writeJson(STATS_KEY, { ...cached, downtime, studio });
}

function parseMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  const cutoff = Date.now() - CHAT_MAX_AGE_MS;
  return value
    .filter(
      (m): m is ChatMessage =>
        isRecord(m) &&
        typeof m.id === "string" &&
        typeof m.author === "string" &&
        typeof m.text === "string" &&
        typeof m.at === "string" &&
        new Date(m.at).getTime() >= cutoff &&
        (m.kind === "text" || m.kind === "paid") &&
        (typeof m.amount === "string" || m.amount === null),
    )
    .slice(-60);
}

function parsePoll(value: unknown): ChatData["polls"]["long"] {
  if (!isRecord(value) || typeof value.question !== "string") return null;
  if (!Array.isArray(value.choices)) return null;
  const choices = value.choices.filter(
    (choice): choice is { text: string; percent: number | null } =>
      isRecord(choice) &&
      typeof choice.text === "string" &&
      (typeof choice.percent === "number" || choice.percent === null),
  );
  if (choices.length === 0) return null;
  return {
    question: value.question,
    choices,
    total_votes:
      typeof value.total_votes === "string" ? value.total_votes : null,
  };
}

export function readChatCache(): CachedChat | null {
  const raw = readJson(CHAT_KEY);
  if (!isRecord(raw) || typeof raw.fetched_at !== "string") return null;
  const fetchedAt = new Date(raw.fetched_at).getTime();
  if (Number.isNaN(fetchedAt)) return null;
  const pollsRaw = isRecord(raw.polls) ? raw.polls : {};
  const pollFresh = Date.now() - fetchedAt <= POLL_MAX_AGE_MS;
  return {
    long: parseMessages(raw.long),
    short: parseMessages(raw.short),
    polls: {
      long: pollFresh ? parsePoll(pollsRaw.long) : null,
      short: pollFresh ? parsePoll(pollsRaw.short) : null,
    },
    fetched_at: raw.fetched_at,
  };
}

export function writeChatCache(cached: CachedChat): void {
  // Khaali chat (public copy par server fetch fail ho to aisi aati
  // hai) save ki hui asal chat ko na mitaye, aur purana jawab
  // taaze cache ke upar na likhe.
  const previous = readChatCache();
  if (previous) {
    const previousCount = previous.long.length + previous.short.length;
    const nextCount = cached.long.length + cached.short.length;
    if (previousCount > 0 && nextCount === 0) return;
    if (
      new Date(previous.fetched_at).getTime() >
      new Date(cached.fetched_at).getTime()
    ) {
      return;
    }
  }
  writeJson(CHAT_KEY, cached);
}
