// Actions for the Live Subscriber Tracker.
//
// One fixed channel: Priyesh Marvel Verse (UCuOLREVLaR_ngG1SrS-VdMw).
// Subscriber/video counts and the channel view total come from the
// SocialCounts live API. That API allows only 100 requests/hour/IP
// (RateLimit header, checked 25 Dec 2026), so polling it every second
// exhausts the public copy's quota in ~100 seconds and every fetch
// after that fails with 429 — the public page then froze on the synced
// snapshot with "—" for the live cards. So channel counts are cached
// server-side and refetched at most every ~40s (90/hour), with 429
// backoff and a YouTube browse fallback for subscribers/videos while
// SocialCounts is limited. The live streams' view counts and watching
// counts still refresh on every 1-second poll, so Total Views and the
// live cards tick every second. YouTube's channel view total only
// updates in delayed
// batches, so Total Views is kept real-time by also fetching both
// live streams' own view counts every poll (YouTube's public player
// endpoint) and adding their growth since the channel total last
// moved — anchored in view_baseline so nothing double-counts and the
// number never goes backwards. A snapshot row is stored only when a
// count changes or the last row is ~55s old, so the history stays
// meaningful without a row per second. A failed fetch keeps and
// serves the last stored snapshot with its time — the page never
// shows an invented number.

import {
  defineAction,
  refreshStatus,
  refreshStatusSchema,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";

const CHANNEL_ID = "UCuOLREVLaR_ngG1SrS-VdMw";
const SOURCE_URL = `https://api.socialcounts.org/youtube-live-subscriber-count/${CHANNEL_ID}`;
// Public link wali copy read-only hoti hai: wahan DB writes fail
// hote hain. Isliye live fetch ka result kabhi save par nirbhar nahi
// rakha jata — save best-effort hai, aur baseline/history ki copy
// memory me bhi rehti hai taaki public copy par bhi har second
// taaza count dikhe, purana snapshot nahi.
// Priyesh ke dono 24/7 countdown live streams; inke view counts hi
// Total Views ko real-time rakhte hain.
const LIVE_HORIZONTAL_ID = "gS3865HXP7A";
const LIVE_VERTICAL_ID = "nl8RacdE3X8";
const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false";
const METADATA_URL =
  "https://www.youtube.com/youtubei/v1/updated_metadata?prettyPrint=false";
const NEXT_URL = "https://www.youtube.com/youtubei/v1/next?prettyPrint=false";
const LIVE_CHAT_URL =
  "https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?prettyPrint=false";
const BROWSE_URL =
  "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false";
// SocialCounts: 100 requests/hour/IP. Har ~40s me ek fetch = 90/hour,
// limit ke andar. Isse tez poll karne par 429 aata hai aur public
// page purane snapshot par atak jata hai (25 Dec 2026 wala bug).
const CHANNEL_FETCH_GAP_MS = 40_000;
const CHANNEL_FORCE_GAP_MS = 15_000;
const BROWSE_FETCH_GAP_MS = 30_000;
const REFRESH_KEY = "channel-stats";
const SNAPSHOT_MIN_GAP_MS = 55_000;
// Page har second poll karta hai aur ek fetch ko hi ~1s lag jata hai,
// isliye overlapping polls ko ek hi fetch share karna hai — warna wo
// refresh lock aur DB par takrate hain aur beech-beech me purana ya
// aadha data dikh jata hai (wahi glitch tha).
const MIN_FETCH_GAP_MS = 900;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 1500;

interface LiveViews {
  horizontal: number;
  vertical: number;
}

/** Abhi dekh rahe viewers, dono live streams par (YouTube direct). */
type Watching = LiveViews;

interface ChannelStats {
  subscribers: number;
  /** Real-time Total Views (channel total + live growth since baseline). */
  views: number;
  videos: number;
  liveViews: LiveViews | null;
  watching: Watching | null;
  /** Latest data of any kind (live views refresh every poll). */
  fetchedAt: Date;
  /** When the subscriber count itself was last fetched from source. */
  channelFetchedAt: Date;
}

/** Channel counts from SocialCounts (or the YouTube browse fallback). */
interface ChannelCounts {
  subscribers: number;
  channelViews: number;
  videos: number;
  fetchedAt: Date;
}

const statsSchema = z.object({
  subscribers: z.number(),
  views: z.number(),
  videos: z.number(),
  live_views: z
    .object({ horizontal: z.number(), vertical: z.number() })
    .nullable(),
  watching: z
    .object({ horizontal: z.number(), vertical: z.number() })
    .nullable(),
  fetched_at: z.string(),
  channel_fetched_at: z.string(),
});

const chatMessageSchema = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string(),
  at: z.string(),
  kind: z.enum(["text", "paid"]),
  amount: z.string().nullable(),
});

const pollSchema = z
  .object({
    question: z.string(),
    choices: z.array(
      z.object({ text: z.string(), percent: z.number().nullable() }),
    ),
    total_votes: z.string().nullable(),
  })
  .nullable();

const historyPointSchema = z.object({
  t: z.string(),
  subscribers: z.number(),
});

const downtimeSchema = z.object({
  stopped_at: z.string().nullable(),
  stopped_approx: z.boolean(),
  back_live_at: z.string(),
  gap_seconds: z.number().nullable(),
  gap_upper_bound: z.boolean(),
});

type Downtime = z.infer<typeof downtimeSchema>;

const studioStatsSchema = z.object({
  channel_watchtime_lifetime_hours: z.number(),
  channel_watchtime_28d_hours: z.number(),
  long_watchtime_hours: z.number(),
  long_views: z.string(),
  long_subscribers_gained: z.number(),
  long_views_48h: z.number(),
  long_impressions: z.string(),
  processed_through: z.string(),
});

type StudioStats = z.infer<typeof studioStatsSchema>;

// Studio se check kiye numbers (25 Dec 2026), 23 Dec 2026 tak
// processed: channel ka total watchtime lifetime 746.7 hours aur
// pichhle 28 din 745.1 hours, aur Long stream ke since-uploaded
// numbers (410.9 hours sirf Long stream ka watchtime hai, channel
// lifetime nahi — dono alag-alag dikhte hain). Jab tak bahar se
// updateStudioStats se naye Studio numbers nahi aate, page yahi
// dikhata hai; uske baad DB wali row chalti hai.
const DEFAULT_STUDIO_STATS: StudioStats = {
  channel_watchtime_lifetime_hours: 746.7,
  channel_watchtime_28d_hours: 745.1,
  long_watchtime_hours: 410.9,
  long_views: "38.0K",
  long_subscribers_gained: 143,
  long_views_48h: 49313,
  long_impressions: "2.3L",
  processed_through: "23 Dec 2026",
};

/** DB wali studio row, na ho ya padhna fail ho to screenshot wale numbers. */
async function readStudioStats(ctx: Ctx): Promise<StudioStats> {
  try {
    const db = ctx.db<typeof schema>();
    const [row] = await db
      .select()
      .from(schema.studioStats)
      .where(eq(schema.studioStats.id, 1))
      .limit(1);
    if (!row) return DEFAULT_STUDIO_STATS;
    return {
      // Channel watchtime columns se pehle likhi row me ye null
      // honge; tab aakhri check kiye Studio numbers dikhao.
      channel_watchtime_lifetime_hours:
        row.channelWatchtimeLifetimeHours ??
        DEFAULT_STUDIO_STATS.channel_watchtime_lifetime_hours,
      channel_watchtime_28d_hours:
        row.channelWatchtime28dHours ??
        DEFAULT_STUDIO_STATS.channel_watchtime_28d_hours,
      long_watchtime_hours: row.longWatchtimeHours,
      long_views: row.longViews,
      long_subscribers_gained: row.longSubscribersGained,
      long_views_48h: row.longViews48h,
      long_impressions: row.longImpressions,
      processed_through: row.processedThrough,
    };
  } catch {
    return DEFAULT_STUDIO_STATS;
  }
}

// Aakhri recorded restart (24 Dec 2026 raat): stream 23:36:11 IST
// par wapas live hua, exact band second record nahi tha isliye
// stopped time "about 11:35 PM" aur gap "under 90 seconds" hai.
// Jab tak bahar se updateDowntime se naya restart record nahi
// hota, page yahi dikhata hai; uske baad DB wali row chalti hai.
const DEFAULT_DOWNTIME: Downtime = {
  stopped_at: new Date("2026-12-24T23:35:00+05:30").toISOString(),
  stopped_approx: true,
  back_live_at: new Date("2026-12-24T23:36:11+05:30").toISOString(),
  gap_seconds: 90,
  gap_upper_bound: true,
};

/** DB wali downtime row, na ho ya padhna fail ho to recorded default. */
async function readDowntime(ctx: Ctx): Promise<Downtime> {
  try {
    const db = ctx.db<typeof schema>();
    const [row] = await db
      .select()
      .from(schema.streamDowntime)
      .where(eq(schema.streamDowntime.id, 1))
      .limit(1);
    if (!row) return DEFAULT_DOWNTIME;
    return {
      stopped_at: row.stoppedAt ? row.stoppedAt.toISOString() : null,
      stopped_approx: row.stoppedApprox !== 0,
      back_live_at: row.backLiveAt.toISOString(),
      gap_seconds: row.gapSeconds,
      gap_upper_bound: row.gapUpperBound !== 0,
    };
  } catch {
    // Public read-only copy par table sync se pehle ki ho sakti hai;
    // tab bhi recorded restart hi dikhe, section khaali na ho.
    return DEFAULT_DOWNTIME;
  }
}

/** Studio/downtime numbers sirf owner (ya uska Muse) badal sakta hai —
 *  public/shared viewer inhe falsify na kar sake. */
function requireOwner(ctx: Ctx): void {
  if (ctx.viewer?.isOwner !== true) {
    throw new Error("Ye stats sirf channel owner update kar sakta hai.");
  }
}

export const Actions = {
  getStats: defineAction({
    description:
      "Fetches the Priyesh Marvel Verse channel's live subscriber count and real-time total views (channel total plus both live streams' growing view counts) right now, stores a snapshot if a count changed, and returns the current counts with the growth history and refresh status.",
    request: z.object({}),
    response: z.object({
      current: statsSchema.nullable(),
      history: z.array(historyPointSchema),
      downtime: downtimeSchema,
      studio: studioStatsSchema,
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const live = await fetchCoalesced(ctx).catch(() => null);
      const db = ctx.db<typeof schema>();
      // DB reads bhi best-effort: public copy par kuch bhi fail ho,
      // taaza live count jawab me jana hi chahiye.
      const latest = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1)
        .then((rows) => rows[0] ?? null)
        .catch(() => null);
      // Fetch fail ho jaye to bhi screen par wahi number rahe jo abhi
      // dikh raha tha — peeche jaana ya gayab hona hi glitch lagta hai.
      let fallback: ChannelStats | null = lastGood;
      if (!fallback && latest) {
        const baseline = await db
          .select()
          .from(schema.viewBaseline)
          .where(eq(schema.viewBaseline.id, 1))
          .limit(1)
          .then((rows) => rows[0] ?? null)
          .catch(() => null);
        fallback = {
          subscribers: latest.subscriberCount,
          views: Math.max(
            latest.viewCount,
            baseline?.displayedViews ?? 0,
            memoryBaseline?.displayedViews ?? 0,
          ),
          videos: latest.videoCount,
          liveViews: lastLiveViews,
          watching: lastWatching,
          fetchedAt: latest.fetchedAt,
          channelFetchedAt: latest.fetchedAt,
        };
      }
      const current: ChannelStats | null = live ?? fallback;
      const rows = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(HISTORY_LIMIT)
        .catch(() => []);
      const stored = rows.reverse().map((row) => ({
        t: row.fetchedAt.toISOString(),
        subscribers: row.subscriberCount,
      }));
      // Public copy par snapshot save nahi hota, isliye memory wale
      // points bhi milao — warna wahan graph purane count par atka
      // rehta hai. Ek hi pal ke duplicate point ek hi baar rakho.
      const seen = new Set(stored.map((p) => `${p.t}:${p.subscribers}`));
      const history = [
        ...stored,
        ...memoryHistory.filter(
          (p) => !seen.has(`${p.t}:${p.subscribers}`),
        ),
      ]
        .sort((a, b) => a.t.localeCompare(b.t))
        .slice(-HISTORY_LIMIT);
      // The live point belongs on the chart even before it is stored.
      if (current && history[history.length - 1]?.subscribers !== current.subscribers) {
        history.push({
          t: current.fetchedAt.toISOString(),
          subscribers: current.subscribers,
        });
      }
      return {
        current: current
          ? {
              subscribers: current.subscribers,
              views: current.views,
              videos: current.videos,
              live_views: current.liveViews,
              watching: current.watching,
              fetched_at: current.fetchedAt.toISOString(),
              channel_fetched_at: current.channelFetchedAt.toISOString(),
            }
          : null,
        history,
        downtime: await readDowntime(ctx),
        studio: await readStudioStats(ctx),
        status: await safeRefreshStatus(ctx),
      };
    },
  }),

  updateDowntime: defineAction({
    description:
      "Records the countdown stream's latest downtime — when it stopped and when it came back live — so the tracker's Stream Last Downtime section updates automatically after a restart. Pass back_live_at always; pass stopped_at for the exact gap, or gap_seconds if only the gap length is known.",
    request: z.object({
      stopped_at: z.string().min(1).optional(),
      back_live_at: z.string().min(1),
      gap_seconds: z.number().int().min(0).max(7 * 24 * 60 * 60).optional(),
    }),
    response: z.object({ downtime: downtimeSchema }),
    async handler(ctx, args): Promise<{ downtime: Downtime }> {
      requireOwner(ctx);
      const backLiveAt = new Date(args.back_live_at);
      if (Number.isNaN(backLiveAt.getTime())) {
        throw new Error("back_live_at must be a valid date/time.");
      }
      if (backLiveAt.getTime() > Date.now() + 5 * 60 * 1000) {
        throw new Error("back_live_at cannot be in the future.");
      }
      let stoppedAt: Date | null = null;
      let gapSeconds: number | null = null;
      if (args.stopped_at) {
        stoppedAt = new Date(args.stopped_at);
        if (Number.isNaN(stoppedAt.getTime())) {
          throw new Error("stopped_at must be a valid date/time.");
        }
        if (stoppedAt.getTime() > backLiveAt.getTime()) {
          throw new Error("stopped_at cannot be after back_live_at.");
        }
        gapSeconds = Math.round(
          (backLiveAt.getTime() - stoppedAt.getTime()) / 1000,
        );
      } else if (args.gap_seconds !== undefined) {
        gapSeconds = args.gap_seconds;
        stoppedAt = new Date(backLiveAt.getTime() - gapSeconds * 1000);
      }
      const db = ctx.db<typeof schema>();
      const row = {
        id: 1,
        stoppedAt,
        stoppedApprox: 0,
        backLiveAt,
        gapSeconds,
        gapUpperBound: 0,
        updatedAt: new Date(),
      };
      const [stored] = await db
        .select()
        .from(schema.streamDowntime)
        .where(eq(schema.streamDowntime.id, 1))
        .limit(1);
      if (!stored) {
        await db.insert(schema.streamDowntime).values(row);
      } else {
        await db
          .update(schema.streamDowntime)
          .set(row)
          .where(eq(schema.streamDowntime.id, 1));
      }
      ctx.invalidateQueries();
      return { downtime: await readDowntime(ctx) };
    },
  }),

  updateStudioStats: defineAction({
    description:
      "Updates the YouTube Studio stats shown on the tracker — the channel's total watchtime (lifetime and last 28 days) and the Long stream's stats (watchtime hours, views since uploaded, subscribers gained, 48-hour views, impressions), plus the date Studio data is processed through — so they stay current whenever Studio is checked. Pass only the fields that changed; omitted fields keep their current values.",
    request: z.object({
      channel_watchtime_lifetime_hours: z
        .number()
        .min(0)
        .max(10_000_000)
        .optional(),
      channel_watchtime_28d_hours: z.number().min(0).max(10_000_000).optional(),
      long_watchtime_hours: z.number().min(0).max(10_000_000).optional(),
      long_views: z.string().trim().min(1).max(20).optional(),
      long_subscribers_gained: z
        .number()
        .int()
        .min(-10_000_000)
        .max(10_000_000)
        .optional(),
      long_views_48h: z.number().int().min(0).max(10_000_000_000).optional(),
      long_impressions: z.string().trim().min(1).max(20).optional(),
      processed_through: z.string().trim().min(1).max(40).optional(),
    }),
    response: z.object({ studio: studioStatsSchema }),
    async handler(ctx, args): Promise<{ studio: StudioStats }> {
      requireOwner(ctx);
      const current = await readStudioStats(ctx);
      const next: StudioStats = {
        channel_watchtime_lifetime_hours:
          args.channel_watchtime_lifetime_hours ??
          current.channel_watchtime_lifetime_hours,
        channel_watchtime_28d_hours:
          args.channel_watchtime_28d_hours ??
          current.channel_watchtime_28d_hours,
        long_watchtime_hours:
          args.long_watchtime_hours ?? current.long_watchtime_hours,
        long_views: args.long_views ?? current.long_views,
        long_subscribers_gained:
          args.long_subscribers_gained ?? current.long_subscribers_gained,
        long_views_48h: args.long_views_48h ?? current.long_views_48h,
        long_impressions: args.long_impressions ?? current.long_impressions,
        processed_through:
          args.processed_through ?? current.processed_through,
      };
      const db = ctx.db<typeof schema>();
      const row = {
        id: 1,
        channelWatchtimeLifetimeHours:
          next.channel_watchtime_lifetime_hours,
        channelWatchtime28dHours: next.channel_watchtime_28d_hours,
        longWatchtimeHours: next.long_watchtime_hours,
        longViews: next.long_views,
        longSubscribersGained: next.long_subscribers_gained,
        longViews48h: next.long_views_48h,
        longImpressions: next.long_impressions,
        processedThrough: next.processed_through,
        updatedAt: new Date(),
      };
      const [stored] = await db
        .select()
        .from(schema.studioStats)
        .where(eq(schema.studioStats.id, 1))
        .limit(1);
      if (!stored) {
        await db.insert(schema.studioStats).values(row);
      } else {
        await db
          .update(schema.studioStats)
          .set(row)
          .where(eq(schema.studioStats.id, 1));
      }
      ctx.invalidateQueries();
      return { studio: await readStudioStats(ctx) };
    },
  }),

  refreshStats: defineAction({
    description:
      "Refreshes the Priyesh Marvel Verse channel counts from the live source and stores a snapshot; used by the every-minute schedule so history keeps growing while the page is closed.",
    request: z.object({}),
    response: z.object({
      current: statsSchema.nullable(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      // Manual "Refresh now" / cron: channel count cache ko bypass
      // karke taaza lane ki koshish karo (rate-limit backoff phir bhi
      // lagu rehta hai, warna quota phir khatam ho jayegi).
      const live = await fetchCoalesced(ctx, true).catch(() => null);
      ctx.invalidateQueries();
      return {
        current: live
          ? {
              subscribers: live.subscribers,
              views: live.views,
              videos: live.videos,
              live_views: live.liveViews,
              watching: live.watching,
              fetched_at: live.fetchedAt.toISOString(),
              channel_fetched_at: live.channelFetchedAt.toISOString(),
            }
          : null,
        status: await safeRefreshStatus(ctx),
      };
    },
  }),

  getLiveChat: defineAction({
    description:
      "Returns the latest live chat messages from both Priyesh Marvel Verse countdown streams (Long horizontal and Short vertical), fetched directly from YouTube.",
    request: z.object({}),
    response: z.object({
      long: z.array(chatMessageSchema),
      short: z.array(chatMessageSchema),
      polls: z.object({ long: pollSchema, short: pollSchema }),
      fetched_at: z.string(),
    }),
    async handler() {
      const [long, short] = await Promise.all([
        refreshChat("long"),
        refreshChat("short"),
      ]);
      return {
        long,
        short,
        polls: { long: currentPoll("long"), short: currentPoll("short") },
        fetched_at: new Date().toISOString(),
      };
    },
  }),

} satisfies ActionsModule;

/**
 * Refresh status best-effort hai: public read-only copy par ye padhna
 * fail ho jaye to bhi taaza count (Long/Short live views ke saath)
 * jawab me jana chahiye, pura action fail nahi hona chahiye.
 */
async function safeRefreshStatus(ctx: Ctx) {
  return refreshStatus(ctx, REFRESH_KEY).catch(() => ({
    key: REFRESH_KEY,
    asOf: null,
    attemptedAt: null,
    running: false,
    late: false,
    runningUntil: null,
    error: null,
    items: {},
  }));
}

// Ek samay par ek hi bahari fetch; baaki polls usi ka result lete hain
// ya pichhle second ka result. Isse count kabhi peeche nahi jata aur
// screen par aadha/purana data flash nahi hota.
let inFlight: Promise<ChannelStats> | null = null;
let lastGood: ChannelStats | null = null;
let lastLiveViews: LiveViews | null = null;
let lastWatching: Watching | null = null;
// Read-only public copy ke liye memory wali copy: DB save fail ho
// jaye tab bhi baseline aur history aage badhte rehte hain.
let memoryBaseline: {
  channelViews: number;
  liveViews: number;
  displayedViews: number;
} | null = null;
const memoryHistory: Array<{ t: string; subscribers: number }> = [];

async function fetchCoalesced(
  ctx: Ctx,
  forceChannel = false,
): Promise<ChannelStats> {
  if (inFlight) return inFlight;
  if (
    !forceChannel &&
    lastGood &&
    Date.now() - lastGood.fetchedAt.getTime() < MIN_FETCH_GAP_MS
  ) {
    return lastGood;
  }
  inFlight = fetchAndStore(ctx, forceChannel)
    .then((stats) => {
      lastGood = stats;
      if (stats.liveViews) lastLiveViews = stats.liveViews;
      if (stats.watching) lastWatching = stats.watching;
      return stats;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Ek poll ka pura fetch. Har hissa independent hai: channel count
 * (cache se ya ~40s par source se), dono live views aur dono watching
 * counts parallel me aate hain. Ek hissa fail ho jaye to baaki phir
 * bhi taaza aate hain — pehle channel fetch fail (SocialCounts 429)
 * hone par pura jawab purana snapshot ban jata tha aur Long/Short
 * cards par "—" dikhta tha. Koi refresh-helper/DB-lock is raaste me
 * nahi hai, taaki public read-only copy par bhi fetch chale; DB save
 * sirf best-effort hai.
 */
async function fetchAndStore(
  ctx: Ctx,
  forceChannel: boolean,
): Promise<ChannelStats> {
  const [channel, horizontalRaw, verticalRaw, watchingH, watchingV] =
    await Promise.all([
      getChannelCounts(ctx, forceChannel),
      fetchLiveViewCount(AbortSignal.timeout(8_000), LIVE_HORIZONTAL_ID).catch(
        () => null,
      ),
      fetchLiveViewCount(AbortSignal.timeout(8_000), LIVE_VERTICAL_ID).catch(
        () => null,
      ),
      fetchWatchingCount(AbortSignal.timeout(8_000), LIVE_HORIZONTAL_ID).catch(
        () => null,
      ),
      fetchWatchingCount(AbortSignal.timeout(8_000), LIVE_VERTICAL_ID).catch(
        () => null,
      ),
    ]);
  if (!channel) {
    throw new Error("Subscriber count abhi nahi mil paya.");
  }
  // Ek stream ka count ek poll fail ho jaye to uska pichhla count
  // rakho — dono cards gayab hokar wapas aana hi glitch tha.
  const horizontal = horizontalRaw ?? lastLiveViews?.horizontal ?? null;
  const vertical = verticalRaw ?? lastLiveViews?.vertical ?? null;
  const watchingHorizontal = watchingH ?? lastWatching?.horizontal ?? null;
  const watchingVertical = watchingV ?? lastWatching?.vertical ?? null;
  const liveViews: LiveViews | null =
    horizontal !== null && vertical !== null
      ? { horizontal, vertical }
      : null;
  const watching: Watching | null =
    watchingHorizontal !== null && watchingVertical !== null
      ? { horizontal: watchingHorizontal, vertical: watchingVertical }
      : null;
  const fetchedAt = new Date();
  const views = await realTimeViews(
    ctx,
    channel.channelViews,
    liveViews,
    fetchedAt,
  );
  const stats: ChannelStats = {
    subscribers: channel.subscribers,
    views,
    videos: channel.videos,
    liveViews,
    watching,
    fetchedAt,
    channelFetchedAt: channel.fetchedAt,
  };
  // Channel count asal source se aaya ho tabhi history/snapshot
  // badhao; purane snapshot fallback par naye point mat banao.
  const channelIsReal =
    Date.now() - channel.fetchedAt.getTime() < 10 * 60 * 1000;
  if (channelIsReal) {
    const lastMemory = memoryHistory[memoryHistory.length - 1];
    if (
      !lastMemory ||
      lastMemory.subscribers !== stats.subscribers ||
      stats.fetchedAt.getTime() - new Date(lastMemory.t).getTime() >=
        SNAPSHOT_MIN_GAP_MS
    ) {
      memoryHistory.push({
        t: stats.fetchedAt.toISOString(),
        subscribers: stats.subscribers,
      });
      const cutoff = Date.now() - RETENTION_MS;
      while (
        memoryHistory.length > HISTORY_LIMIT ||
        (memoryHistory[0] &&
          new Date(memoryHistory[0].t).getTime() < cutoff)
      ) {
        memoryHistory.shift();
      }
    }
    // DB save best-effort hai. Public link wali read-only copy par
    // ye fail hoga — tab bhi taaza count hi jawab me jayega.
    try {
      const db = ctx.db<typeof schema>();
      const [latest] = await db
        .select()
        .from(schema.snapshots)
        .orderBy(desc(schema.snapshots.id))
        .limit(1);
      const changed =
        !latest || latest.subscriberCount !== stats.subscribers;
      const stale =
        !latest ||
        stats.fetchedAt.getTime() - latest.fetchedAt.getTime() >=
          SNAPSHOT_MIN_GAP_MS;
      if (changed || stale) {
        await db.insert(schema.snapshots).values({
          subscriberCount: stats.subscribers,
          viewCount: stats.views,
          videoCount: stats.videos,
          fetchedAt: stats.fetchedAt,
        });
      }
      await db
        .delete(schema.snapshots)
        .where(
          lt(schema.snapshots.fetchedAt, new Date(Date.now() - RETENTION_MS)),
        );
    } catch {
      // Read-only copy: taaza count memory se hi serve hoga.
    }
  }
  return stats;
}

// Channel counts ka memory cache + rate-limit ki haalat. Public copy
// par bhi yahi chalta hai (DB nahi chahiye).
let channelCache: ChannelCounts | null = null;
let channelInFlight: Promise<ChannelCounts | null> | null = null;
let socialCountsBackoffUntil = 0;
let browseBackoffUntil = 0;
let lastBrowseAttemptAt = 0;
let lastSocialFetchAt = 0;

class RateLimitError extends Error {
  retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super("Live count source rate limit.");
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Channel counts, rate-limit ke hisaab se: SocialCounts zyada se
 * zyada har ~40s (100/hour/IP limit ke andar), aur subscribers/
 * videos seedha YouTube browse se har ~30s cross-check — SocialCounts
 * ka api count kabhi peeche reh jata tha aur tracker old stat
 * dikhata tha, YouTube ka apna exact count taaza hota hai. Channel
 * views SocialCounts se hi aate hain (browse me total views nahi
 * milta). Dono fail hon to cache, phir DB snapshot — kabhi invented
 * number nahi. Manual refresh (force) cache bypass karta hai lekin
 * rate-limit backoff nahi.
 */
async function getChannelCounts(
  ctx: Ctx,
  force: boolean,
): Promise<ChannelCounts | null> {
  if (channelInFlight) return channelInFlight;
  const now = Date.now();
  const socialDue =
    !channelCache ||
    now - lastSocialFetchAt >= (force ? 5_000 : CHANNEL_FETCH_GAP_MS);
  const browseDue =
    now - lastBrowseAttemptAt >=
    (force ? CHANNEL_FORCE_GAP_MS : BROWSE_FETCH_GAP_MS);
  if (channelCache && !socialDue && !browseDue) {
    return channelCache;
  }
  channelInFlight = (async (): Promise<ChannelCounts | null> => {
    let social: {
      subscribers: number;
      channelViews: number;
      videos: number;
    } | null = null;
    if (socialDue && Date.now() >= socialCountsBackoffUntil) {
      try {
        social = await fetchChannelCounts(AbortSignal.timeout(8_000));
        lastSocialFetchAt = Date.now();
      } catch (error) {
        socialCountsBackoffUntil =
          Date.now() +
          (error instanceof RateLimitError ? error.retryAfterMs : 20_000);
      }
    }
    let yt: { subscribers: number; videos: number | null } | null = null;
    if (browseDue && Date.now() >= browseBackoffUntil) {
      lastBrowseAttemptAt = Date.now();
      try {
        yt = await fetchChannelCountsFromYouTube(
          AbortSignal.timeout(10_000),
        );
      } catch {
        browseBackoffUntil = Date.now() + BROWSE_FETCH_GAP_MS;
      }
    }
    if (social || yt) {
      const prev = channelCache ?? (await snapshotChannelCounts(ctx));
      const channelViews = social?.channelViews ?? prev?.channelViews ?? 0;
      // Channel views ka koi asal number hi na ho to aadha count
      // mat banao; purana snapshot fallback behtar hai.
      if (channelViews <= 0) return prev;
      channelCache = {
        // Subscribers YouTube direct se (exact, taaza); na mile to
        // SocialCounts, phir pichhla known count.
        subscribers: yt?.subscribers ?? social?.subscribers ?? prev?.subscribers ?? 0,
        videos: yt?.videos ?? social?.videos ?? prev?.videos ?? 0,
        channelViews,
        fetchedAt: new Date(),
      };
      return channelCache;
    }
    return channelCache ?? (await snapshotChannelCounts(ctx));
  })().finally(() => {
    channelInFlight = null;
  });
  return channelInFlight;
}

/** DB snapshot se aakhri known channel counts (sync ke samay ke). */
async function snapshotChannelCounts(
  ctx: Ctx,
): Promise<ChannelCounts | null> {
  try {
    const db = ctx.db<typeof schema>();
    const [latest] = await db
      .select()
      .from(schema.snapshots)
      .orderBy(desc(schema.snapshots.id))
      .limit(1);
    if (!latest) return null;
    const [baseline] = await db
      .select()
      .from(schema.viewBaseline)
      .where(eq(schema.viewBaseline.id, 1))
      .limit(1)
      .catch(() => [null]);
    return {
      subscribers: latest.subscriberCount,
      // Snapshot ka viewCount real-time estimate hai; asal channel
      // total baseline me hai, wahi realTimeViews ka anchor hai.
      channelViews: baseline?.channelViews ?? latest.viewCount,
      videos: latest.videoCount,
      fetchedAt: latest.fetchedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Total Views, real-time: YouTube ka channel total der se (batch me)
 * update hota hai, lekin dono live streams ke apne view counts lagbhag
 * real-time badhte hain. Displayed total = channel total + baseline ke
 * baad live streams par badhe views. Jab channel total khud update ho
 * jaye to baseline re-anchor ho jata hai, aur displayed number kabhi
 * peeche nahi jata — isliye double-count bhi nahi hota aur views
 * gayab bhi nahi hote. Live counts na milein to channel total hi
 * dikhta hai.
 */
async function realTimeViews(
  ctx: Ctx,
  channelViews: number,
  liveViews: LiveViews | null,
  fetchedAt: Date,
): Promise<number> {
  const db = ctx.db<typeof schema>();
  // Baseline pehle memory se, phir DB se. Public copy par DB wala
  // baseline sync ke samay ka purana hota hai aur wahan update bhi
  // nahi ho sakta, isliye memory wali copy hi use aage badhati hai.
  let baseline = memoryBaseline;
  if (!baseline) {
    try {
      const [row] = await db
        .select()
        .from(schema.viewBaseline)
        .where(eq(schema.viewBaseline.id, 1))
        .limit(1);
      baseline = row
        ? {
            channelViews: row.channelViews,
            liveViews: row.liveViews,
            displayedViews: row.displayedViews,
          }
        : null;
    } catch {
      baseline = null;
    }
  }
  if (!liveViews) {
    // Live counts ek poll ke liye na milein to Total Views peeche
    // mat le jao — jo dikh raha tha wahi rakho, warna number
    // neeche-upar hota dikhta hai.
    const displayed = Math.max(
      channelViews,
      baseline?.displayedViews ?? 0,
    );
    if (baseline) {
      memoryBaseline = { ...baseline, displayedViews: displayed };
    }
    return displayed;
  }
  const liveSum = liveViews.horizontal + liveViews.vertical;

  let displayed: number;
  let anchoredLive: number;
  if (!baseline) {
    displayed = channelViews;
    anchoredLive = liveSum;
  } else if (baseline.channelViews !== channelViews) {
    // Channel total khud badal gaya: naya total pakdo, lekin jo
    // real-time growth pehle se dikh rahi thi use peeche mat le jao.
    displayed = Math.max(baseline.displayedViews, channelViews);
    anchoredLive = liveSum - Math.max(0, displayed - channelViews);
  } else {
    const candidate =
      channelViews + Math.max(0, liveSum - baseline.liveViews);
    displayed = Math.max(baseline.displayedViews, candidate);
    // Live count kabhi reset/ghat jaye to anchor aise rakho ki
    // displayed wahi rahe aur aage ki growth phir judti rahe.
    anchoredLive =
      candidate >= baseline.displayedViews
        ? baseline.liveViews
        : liveSum - Math.max(0, displayed - channelViews);
  }

  // Memory baseline hamesha update karo; DB me save best-effort hai
  // (public read-only copy par fail hoga, aur usi fail ki wajah se
  // pehle pura taaza count discard ho jata tha).
  memoryBaseline = {
    channelViews: channelViews,
    liveViews: anchoredLive,
    displayedViews: displayed,
  };
  try {
    const row = {
      id: 1,
      channelViews: channelViews,
      liveViews: anchoredLive,
      displayedViews: displayed,
      updatedAt: fetchedAt,
    };
    const [stored] = await db
      .select()
      .from(schema.viewBaseline)
      .where(eq(schema.viewBaseline.id, 1))
      .limit(1);
    if (!stored) {
      await db.insert(schema.viewBaseline).values(row);
    } else if (
      stored.channelViews !== row.channelViews ||
      stored.liveViews !== row.liveViews ||
      stored.displayedViews !== row.displayedViews
    ) {
      await db
        .update(schema.viewBaseline)
        .set(row)
        .where(eq(schema.viewBaseline.id, 1));
    }
  } catch {
    // Read-only copy: baseline memory me hi chalega.
  }
  return displayed;
}

/**
 * Ek live stream par abhi dekh rahe viewers, YouTube ke apne
 * updated_metadata endpoint se (watch page yahi poll karta hai,
 * ~7KB jawab). originalViewCount live stream par "watching now"
 * hota hai; isLive na ho to wo total views hota hai, isliye tab
 * count nahi lete.
 */
async function fetchWatchingCount(
  signal: AbortSignal,
  videoId: string,
): Promise<number> {
  const response = await fetch(METADATA_URL, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      context: {
        client: { clientName: "WEB", clientVersion: "2.20241201.00.00" },
      },
      videoId,
    }),
  });
  if (!response.ok) {
    throw new Error(`Watching count source ne ${response.status} diya.`);
  }
  const body: unknown = await response.json();
  const actions = (body as { actions?: unknown } | null)?.actions;
  if (Array.isArray(actions)) {
    for (const action of actions) {
      const renderer = (
        action as {
          updateViewershipAction?: {
            viewCount?: {
              videoViewCountRenderer?: {
                isLive?: unknown;
                originalViewCount?: unknown;
              };
            };
          };
        } | null
      )?.updateViewershipAction?.viewCount?.videoViewCountRenderer;
      if (!renderer) continue;
      if (renderer.isLive !== true) {
        throw new Error("Stream abhi live nahi hai.");
      }
      const watching =
        typeof renderer.originalViewCount === "string"
          ? toCount(Number(renderer.originalViewCount))
          : toCount(renderer.originalViewCount);
      if (watching !== null) return watching;
    }
  }
  throw new Error("Watching count ka jawab samajh nahi aaya.");
}

async function fetchChannelCounts(
  signal: AbortSignal,
): Promise<{ subscribers: number; channelViews: number; videos: number }> {
  const response = await fetch(SOURCE_URL, {
    signal,
    headers: { accept: "application/json" },
  });
  if (response.status === 429) {
    // 100 requests/hour/IP ki limit khatam. Retry-After jitna bolo,
    // utna ruko (30s se 10 minute ke beech) — tab tak YouTube browse
    // fallback subscribers deta rahega.
    const retryAfter = Number(response.headers.get("retry-after"));
    const retryMs =
      Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(600_000, Math.max(30_000, retryAfter * 1000))
        : 60_000;
    throw new RateLimitError(retryMs);
  }
  if (!response.ok) {
    throw new Error(`Live count source ne ${response.status} diya.`);
  }
  const body: unknown = await response.json();
  const counters = (body as { counters?: unknown } | null)?.counters as
    | { api?: unknown; estimation?: unknown }
    | undefined;
  const raw = (counters?.api ?? counters?.estimation) as
    | { subscriberCount?: unknown; viewCount?: unknown; videoCount?: unknown }
    | undefined;
  const subscribers = toCount(raw?.subscriberCount);
  const channelViews = toCount(raw?.viewCount);
  const videos = toCount(raw?.videoCount);
  if (subscribers === null || channelViews === null || videos === null) {
    throw new Error("Live count source ka jawab samajh nahi aaya.");
  }
  return { subscribers, channelViews, videos };
}

/**
 * Subscribers + videos seedha YouTube channel browse se
 * cross-check (SocialCounts ka api count kabhi peeche reh jata
 * hai); SocialCounts limited/fail ho tab bhi yahi kaam aata hai. Chhote channel par count exact milta
 * hai ("332 subscribers"); "1.23K subscribers" jaisa rounded mile
 * to use nahi lete — galat/rounded number dikhane se purana sahi
 * count behtar hai. Jawab ~366KB hai, isliye ye sirf fallback hai
 * aur zyada se zyada har ~30s me chalta hai.
 */
async function fetchChannelCountsFromYouTube(
  signal: AbortSignal,
): Promise<{ subscribers: number; videos: number | null }> {
  const body = await postInnertube(BROWSE_URL, { browseId: CHANNEL_ID }, signal);
  let subscribers: number | null = null;
  let videos: number | null = null;
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== "object" || depth > 14) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      if (typeof value === "string") {
        if (subscribers === null) {
          const m = value.match(/^(\d[\d,]*) subscribers$/);
          if (m?.[1]) subscribers = Number(m[1].replace(/,/g, ""));
        }
        if (videos === null) {
          const m = value.match(/^(\d[\d,]*) videos$/);
          if (m?.[1]) videos = Number(m[1].replace(/,/g, ""));
        }
      } else {
        visit(value, depth + 1);
      }
    }
  };
  visit(body, 0);
  if (subscribers === null || !Number.isFinite(subscribers)) {
    throw new Error("YouTube se subscriber count nahi mila.");
  }
  return { subscribers, videos };
}

/**
 * Ek live stream ka abhi ka view count, YouTube ke public player
 * endpoint se (bina key/sign-in, ~12KB jawab). Ye count channel total
 * ke muqable kahin zyada taaza hota hai.
 */
async function fetchLiveViewCount(
  signal: AbortSignal,
  videoId: string,
): Promise<number> {
  const response = await fetch(PLAYER_URL, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      context: {
        client: { clientName: "WEB", clientVersion: "2.20241201.00.00" },
      },
      videoId,
    }),
  });
  if (!response.ok) {
    throw new Error(`Live views source ne ${response.status} diya.`);
  }
  const body: unknown = await response.json();
  const details = (body as { videoDetails?: unknown } | null)?.videoDetails as
    | { viewCount?: unknown; channelId?: unknown }
    | undefined;
  if (details?.channelId !== CHANNEL_ID) {
    throw new Error("Live views kisi aur channel ke aa gaye.");
  }
  const views =
    typeof details.viewCount === "string"
      ? toCount(Number(details.viewCount))
      : toCount(details.viewCount);
  if (views === null) {
    throw new Error("Live views ka jawab samajh nahi aaya.");
  }
  return views;
}

function toCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

/**
 * Dono live streams ki chat, seedha YouTube se. Chat ka continuation
 * token memory me rehta hai (public read-only copy par bhi chalta
 * hai, DB ki zaroorat nahi): pehli baar `next` endpoint se token
 * milta hai, phir har poll par `get_live_chat` sirf naye messages
 * deta hai. Messages memory me hi rakhe jate hain (aakhri 60), page
 * har second poll karta hai aur server ek stream par ek second
 * me ek se zyada baar YouTube ko nahi poochta, chahe kitne hi log
 * public link khole baithe hon.
 */
type ChatStream = "long" | "short";
type ChatMessage = z.infer<typeof chatMessageSchema>;

interface ChatState {
  continuation: string | null;
  poll: PollResult | null;
  pollSeenAt: number;
  messages: ChatMessage[];
  seen: Set<string>;
  inFlight: Promise<ChatMessage[]> | null;
  lastFetchAt: number;
}

const CHAT_VIDEO_IDS: Record<ChatStream, string> = {
  long: LIVE_HORIZONTAL_ID,
  short: LIVE_VERTICAL_ID,
};
const CHAT_MAX_MESSAGES = 60;
const CHAT_MIN_GAP_MS = 900;

const chatStates: Record<ChatStream, ChatState> = {
  long: { continuation: null, poll: null, pollSeenAt: 0, messages: [], seen: new Set(), inFlight: null, lastFetchAt: 0 },
  short: { continuation: null, poll: null, pollSeenAt: 0, messages: [], seen: new Set(), inFlight: null, lastFetchAt: 0 },
};

async function refreshChat(stream: ChatStream): Promise<ChatMessage[]> {
  const state = chatStates[stream];
  if (state.inFlight) return state.inFlight;
  if (Date.now() - state.lastFetchAt < CHAT_MIN_GAP_MS) {
    return state.messages;
  }
  state.inFlight = fetchChat(stream)
    .catch(() => {
      // Token purana/kharab ho gaya hoga: agle poll par naya token
      // lekar phir try hoga, purane messages screen par rahenge.
      state.continuation = null;
      return state.messages;
    })
    .finally(() => {
      state.lastFetchAt = Date.now();
      state.inFlight = null;
    });
  return state.inFlight;
}

async function fetchChat(stream: ChatStream): Promise<ChatMessage[]> {
  const state = chatStates[stream];
  if (!state.continuation) {
    state.continuation = await fetchChatContinuation(CHAT_VIDEO_IDS[stream]);
    // Naya token matlab chat ki taaza haalat milegi: poll chal raha
    // hoga to is jawab me aayega, nahi aaya to poll khatam samjho.
    state.poll = null;
    state.pollSeenAt = 0;
  }
  const body = await postInnertube(LIVE_CHAT_URL, {
    continuation: state.continuation,
  });
  const continuation = (
    body as {
      continuationContents?: {
        liveChatContinuation?: {
          continuations?: unknown;
          actions?: unknown;
        };
      };
    } | null
  )?.continuationContents?.liveChatContinuation;
  const nextToken = pickContinuation(continuation?.continuations);
  if (nextToken) state.continuation = nextToken;
  const actions = continuation?.actions;
  if (Array.isArray(actions)) {
    for (const action of actions) {
      // Poll band ho to panel close ka action aata hai; tab poll
      // turant hata do, stale timeout ka intezaar mat karo.
      if (
        action &&
        typeof action === "object" &&
        "closeLiveChatActionPanelAction" in action
      ) {
        state.poll = null;
        state.pollSeenAt = 0;
      }
      const poll = findPoll(action);
      if (poll) {
        // Pehle panel wale poll me percent nahi hota, update wale
        // me hota hai. Percent khaali aaye aur purane me ho to
        // purana result rakho, "—" flash na ho.
        const prev = state.poll;
        if (
          prev &&
          prev.question === poll.question &&
          poll.choices.every((c) => c.percent === null) &&
          prev.choices.some((c) => c.percent !== null)
        ) {
          poll.choices = poll.choices.map((c, i) => ({
            ...c,
            percent: prev.choices[i]?.percent ?? null,
          }));
        }
        state.poll = poll;
        state.pollSeenAt = Date.now();
      }
      const message = parseChatAction(action);
      if (!message || state.seen.has(message.id)) continue;
      state.seen.add(message.id);
      state.messages.push(message);
    }
    state.messages.sort((a, b) => a.at.localeCompare(b.at));
    if (state.messages.length > CHAT_MAX_MESSAGES) {
      const dropped = state.messages.splice(
        0,
        state.messages.length - CHAT_MAX_MESSAGES,
      );
      for (const old of dropped) state.seen.delete(old.id);
    }
  }
  return state.messages;
}

/** Chat ka pehla continuation token watch-page wale `next` jawab se. */
async function fetchChatContinuation(videoId: string): Promise<string> {
  const body = await postInnertube(NEXT_URL, { videoId });
  const continuations = (
    body as {
      contents?: {
        twoColumnWatchNextResults?: {
          conversationBar?: {
            liveChatRenderer?: { continuations?: unknown };
          };
        };
      };
    } | null
  )?.contents?.twoColumnWatchNextResults?.conversationBar?.liveChatRenderer
    ?.continuations;
  const token = pickContinuation(continuations);
  if (!token) throw new Error("Live chat ka token nahi mila.");
  return token;
}

function pickContinuation(continuations: unknown): string | null {
  if (!Array.isArray(continuations)) return null;
  for (const entry of continuations) {
    if (!entry || typeof entry !== "object") continue;
    for (const value of Object.values(entry)) {
      const token = (value as { continuation?: unknown } | null)?.continuation;
      if (typeof token === "string" && token) return token;
    }
  }
  return null;
}

async function postInnertube(
  url: string,
  payload: Record<string, unknown>,
  signal: AbortSignal = AbortSignal.timeout(8_000),
): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      context: {
        client: { clientName: "WEB", clientVersion: "2.20241201.00.00" },
      },
      ...payload,
    }),
  });
  if (!response.ok) {
    throw new Error(`YouTube chat source ne ${response.status} diya.`);
  }
  return response.json();
}

interface ChatRenderer {
  id?: unknown;
  authorName?: { simpleText?: unknown };
  message?: { runs?: unknown };
  timestampUsec?: unknown;
  purchaseAmountText?: { simpleText?: unknown };
}

function parseChatAction(action: unknown): ChatMessage | null {
  const item = (
    action as { addChatItemAction?: { item?: Record<string, unknown> } } | null
  )?.addChatItemAction?.item;
  if (!item) return null;
  const paid = item.liveChatPaidMessageRenderer as ChatRenderer | undefined;
  const renderer =
    paid ?? (item.liveChatTextMessageRenderer as ChatRenderer | undefined);
  if (!renderer || typeof renderer.id !== "string") return null;
  const author =
    typeof renderer.authorName?.simpleText === "string"
      ? renderer.authorName.simpleText.slice(0, 80)
      : "";
  if (!author) return null;
  const runs = renderer.message?.runs;
  let text = "";
  if (Array.isArray(runs)) {
    for (const run of runs) {
      const r = run as {
        text?: unknown;
        emoji?: { emojiId?: unknown; shortcuts?: unknown };
      } | null;
      if (typeof r?.text === "string") {
        text += r.text;
      } else if (
        typeof r?.emoji?.emojiId === "string" &&
        r.emoji.emojiId.length <= 8 &&
        /[^\x00-\x7F]/.test(r.emoji.emojiId)
      ) {
        // Aam emoji ka emojiId khud wo akshar hota hai (🎄).
        text += r.emoji.emojiId;
      } else if (Array.isArray(r?.emoji?.shortcuts)) {
        const shortcut = r.emoji.shortcuts[0];
        if (typeof shortcut === "string") text += shortcut;
      }
    }
  }
  text = text.trim().slice(0, 500);
  const usec = Number(renderer.timestampUsec);
  const at =
    Number.isFinite(usec) && usec > 0
      ? new Date(usec / 1000).toISOString()
      : new Date().toISOString();
  const amount =
    paid && typeof paid.purchaseAmountText?.simpleText === "string"
      ? paid.purchaseAmountText.simpleText.slice(0, 40)
      : null;
  if (!text && !amount) return null;
  return {
    id: renderer.id,
    author,
    text,
    at,
    kind: paid ? "paid" : "text",
    amount,
  };
}

/**
 * Chal raha live poll, chat actions ke andar aata hai: pehle
 * showLiveChatActionPanelAction ke panel me pollRenderer, phir har
 * poll par updateLiveChatPollAction me taaza result (25 Dec 2026 ko
 * dono live par asal data dekh kar confirm: question
 * header.pollHeaderRenderer.pollQuestion me, choices seedhe
 * objects me votePercentage/voteRatio ke saath, kul votes
 * header ke metadataText me "574 votes" jaise). Poll na ho to
 * null. Updates har fetch par aate hain, isliye 5 minute tak koi
 * update na aaye to poll khatam/purana maan kar hata dete hain.
 */
type PollResult = NonNullable<z.infer<typeof pollSchema>>;
const POLL_STALE_MS = 5 * 60 * 1000;

function currentPoll(stream: ChatStream): PollResult | null {
  const state = chatStates[stream];
  if (!state.poll) return null;
  if (Date.now() - state.pollSeenAt > POLL_STALE_MS) return null;
  return state.poll;
}

function runsText(value: unknown): string {
  const v = value as { simpleText?: unknown; runs?: unknown } | null;
  if (typeof v?.simpleText === "string") return v.simpleText;
  if (Array.isArray(v?.runs)) {
    return v.runs
      .map((run) => {
        const r = run as { text?: unknown } | null;
        return typeof r?.text === "string" ? r.text : "";
      })
      .join("");
  }
  return "";
}

function parsePoll(renderer: Record<string, unknown>): PollResult | null {
  const header = renderer.header as
    | {
        pollHeaderRenderer?: {
          pollQuestion?: unknown;
          metadataText?: unknown;
        };
        liveChatPollHeaderRenderer?: {
          pollQuestion?: unknown;
          metadataText?: unknown;
        };
      }
    | undefined;
  const headerRenderer =
    header?.pollHeaderRenderer ?? header?.liveChatPollHeaderRenderer;
  const question = runsText(
    headerRenderer?.pollQuestion ??
      (renderer as { pollQuestion?: unknown }).pollQuestion,
  ).trim();
  const rawChoices = renderer.choices;
  if (!question || !Array.isArray(rawChoices)) return null;
  const choices: PollResult["choices"] = [];
  for (const entry of rawChoices) {
    const choice = (
      entry as {
        pollChoiceRenderer?: Record<string, unknown>;
        liveChatPollChoiceRenderer?: Record<string, unknown>;
      } | null
    )?.pollChoiceRenderer ??
      (entry as { liveChatPollChoiceRenderer?: Record<string, unknown> } | null)
        ?.liveChatPollChoiceRenderer ??
      (entry as Record<string, unknown> | null);
    if (!choice) continue;
    const text = runsText(choice.text).trim().slice(0, 120);
    if (!text) continue;
    let percent: number | null = null;
    const pctText = runsText(choice.votePercentage);
    const pctMatch = pctText.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch?.[1]) {
      percent = Math.round(Number(pctMatch[1]));
    } else if (typeof choice.voteRatio === "number") {
      percent = Math.round(choice.voteRatio * 100);
    }
    choices.push({ text, percent });
  }
  if (choices.length === 0) return null;
  // Kul votes header ke metadataText me aata hai
  // ("@priyesh.marvelverse • 5h ago • 574 votes").
  const metadata = runsText(headerRenderer?.metadataText);
  const votesMatch = metadata.match(/([\d,]+(?:\.\d+)?[KkMmLl]?)\s+votes?\b/);
  const totalVotes =
    (votesMatch?.[1] ? `${votesMatch[1]} votes` : null) ??
    (runsText(
      (renderer as { totalVotes?: unknown }).totalVotes ??
        (renderer as { voteCount?: unknown }).voteCount,
    ).trim() || null);
  return { question: question.slice(0, 300), choices, total_votes: totalVotes };
}

/** Chat action ke andar kahin bhi poll renderer dhundho. */
function findPoll(node: unknown, depth = 0): PollResult | null {
  if (!node || typeof node !== "object" || depth > 8) return null;
  const record = node as Record<string, unknown>;
  for (const key of ["liveChatPollRenderer", "pollRenderer"]) {
    const renderer = record[key];
    if (renderer && typeof renderer === "object") {
      const poll = parsePoll(renderer as Record<string, unknown>);
      if (poll) return poll;
    }
  }
  for (const value of Object.values(record)) {
    const poll = findPoll(value, depth + 1);
    if (poll) return poll;
  }
  return null;
}
