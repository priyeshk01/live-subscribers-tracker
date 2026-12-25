import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "./api";
import {
  readChatCache,
  readStatsCache,
  writeChatCache,
  writeStatsCache,
  type Downtime,
  type StudioStats,
} from "./lastKnown";
import avatarUrl from "./assets/channel-avatar.jpg";

const CHANNEL_URL = "https://www.youtube.com/channel/UCuOLREVLaR_ngG1SrS-VdMw";
const LIVE_HORIZONTAL_URL = "https://www.youtube.com/watch?v=gS3865HXP7A";
const LIVE_VERTICAL_URL = "https://www.youtube.com/watch?v=nl8RacdE3X8";
// Public link wali copy read-only hoti hai aur kabhi server se purana
// snapshot aa sakta hai (25 Dec 2026 ko public par old stats dikhe).
// Tab browser seedha in live sources se taaza numbers lata hai
// (dono CORS allow karte hain, 25 Dec 2026 ko confirm): channel ke
// subscribers/views/videos aur dono live streams ke view counts.
// Isse public link par bhi subscribers, Total Views aur Long/Short
// Live Views taaza rehte hain, server snapshot purana ho tab bhi.
const DIRECT_SOURCE_URL =
  "https://api.socialcounts.org/youtube-live-subscriber-count/UCuOLREVLaR_ngG1SrS-VdMw";
const DIRECT_LONG_VIEWS_URL =
  "https://api.socialcounts.org/youtube-video-live-view-count/gS3865HXP7A";
const DIRECT_SHORT_VIEWS_URL =
  "https://api.socialcounts.org/youtube-video-live-view-count/nl8RacdE3X8";
const STALE_AFTER_MS = 8_000;
// Server channel count ~40s cache karta hai (source ki 100/hour/IP
// limit); usse zyada purana ho tabhi browser direct fetch kare.
const CHANNEL_STALE_AFTER_MS = 45_000;
// Countdown ka target wahi hai jo dono live streams par chal raha
// hai: Avengers: Secret Wars, 17 Dec 2027 00:00 IST.
const COUNTDOWN_TARGET_MS = new Date("2027-12-17T00:00:00+05:30").getTime();

// Server ke DEFAULT_DOWNTIME jaisa hi recorded restart, sirf page
// khulne ke pehle pal ke liye jab cache bhi na ho. Asal value
// server se aati hai aur stream restart par bahar se
// updateDowntime action se badal jati hai.
const DEFAULT_DOWNTIME: Downtime = {
  stopped_at: new Date("2026-12-24T23:35:00+05:30").toISOString(),
  stopped_approx: true,
  back_live_at: new Date("2026-12-24T23:36:11+05:30").toISOString(),
  gap_seconds: 90,
  gap_upper_bound: true,
};

// Studio se check kiye numbers (25 Dec 2026), sirf page khulne ke
// pehle pal ke liye jab cache bhi na ho. Asal value server se aati
// hai aur Studio check par bahar se updateStudioStats action se
// badal jati hai. Channel total watchtime (746.7 lifetime, 745.1
// pichhle 28 din) aur Long stream ka watchtime (410.9) alag-alag
// hain, dono alag dikhte hain.
const DEFAULT_STUDIO: StudioStats = {
  channel_watchtime_lifetime_hours: 746.7,
  channel_watchtime_28d_hours: 745.1,
  long_watchtime_hours: 410.9,
  long_views: "38.0K",
  long_subscribers_gained: 143,
  long_views_48h: 49313,
  long_impressions: "2.3L",
  processed_through: "23 Dec 2026",
};

const MILESTONES = [
  250, 500, 750, 1000, 1500, 2000, 2500, 5000, 7500, 10000, 25000, 50000,
  100000, 250000, 500000, 1000000,
];

function nextMilestone(count: number): number {
  return MILESTONES.find((m) => m > count) ?? count + 1000000;
}

function prevMilestone(count: number): number {
  const passed = MILESTONES.filter((m) => m <= count);
  return passed[passed.length - 1] ?? 0;
}

const inr = new Intl.NumberFormat("en-IN");

/** "24 Dec, 11:36:11 PM IST" — hamesha IST, stream wahi chalta hai. */
function formatIst(iso: string, withSeconds: boolean): string {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
    hour12: true,
  }).formatToParts(new Date(iso));
  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const seconds = withSeconds ? `:${get("second")}` : "";
  return `${get("day")} ${get("month")}, ${get("hour")}:${get("minute")}${seconds} ${get("dayPeriod").toUpperCase()} IST`;
}

function formatGap(downtime: Downtime): string {
  const gap = downtime.gap_seconds;
  if (gap === null) return "—";
  let text: string;
  if (gap < 60) {
    text = `${gap} second${gap === 1 ? "" : "s"}`;
  } else if (gap < 3600) {
    const minutes = Math.floor(gap / 60);
    const seconds = gap % 60;
    text = seconds ? `${minutes} min ${seconds} sec` : `${minutes} min`;
  } else {
    const hours = Math.floor(gap / 3600);
    const minutes = Math.floor((gap % 3600) / 60);
    text = minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
  }
  return downtime.gap_upper_bound ? `Under ${text}` : text;
}

const SPARKS: Array<{ dx: number; dy: number; delay: number; size: number }> = [
  { dx: -120, dy: -70, delay: 0, size: 7 },
  { dx: -80, dy: -110, delay: 60, size: 5 },
  { dx: -40, dy: -130, delay: 30, size: 8 },
  { dx: 0, dy: -145, delay: 90, size: 6 },
  { dx: 45, dy: -125, delay: 20, size: 7 },
  { dx: 85, dy: -105, delay: 70, size: 5 },
  { dx: 125, dy: -65, delay: 10, size: 8 },
  { dx: -140, dy: -25, delay: 50, size: 5 },
  { dx: 145, dy: -20, delay: 40, size: 6 },
  { dx: -65, dy: -90, delay: 110, size: 4 },
  { dx: 65, dy: -90, delay: 100, size: 4 },
  { dx: 15, dy: -160, delay: 130, size: 5 },
];

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * Scroll/roll animation tracker ke har number par: har digit ek
 * chhoti window me 0-9 ki strip par roll hota hai jab number
 * badalta hai (hero count jaisa). Comma, +, %, decimal aur saath
 * ka text waise ka waisa rehta hai, sirf digits roll hote hain.
 * Columns right se ginne par number ke digit badhne par bhi har
 * column apni jagah rehta hai. memo isliye ki har second ke poll
 * par sirf badle hue numbers dobara banein.
 */
const RollingText = memo(function RollingText({
  text,
  label,
}: {
  text: string;
  label?: string;
}) {
  const chars = text.split("");
  return (
    <span aria-label={label ?? text} role="img">
      {chars.map((char, i) => {
        const key = chars.length - i;
        if (char < "0" || char > "9") {
          return (
            <span key={key} aria-hidden="true">
              {char}
            </span>
          );
        }
        return (
          <span key={key} className="digit-window" aria-hidden="true">
            <span
              className="digit-strip"
              style={{ transform: `translateY(-${char}em)` }}
            >
              {DIGITS.map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
});

function Odometer({ value }: { value: number }) {
  return (
    <RollingText
      text={String(value)}
      label={`${inr.format(value)} subscribers`}
    />
  );
}

/**
 * Avengers: Secret Wars countdown — stream par chalne wala hi
 * countdown tracker me bhi, har second tick hota hai. Numbers
 * RollingText se roll hote hain, baaki tracker numbers ki tarah.
 * Koi server data nahi chahiye, isliye count load hone se pehle
 * bhi dikhta hai.
 */
function SecretWarsCountdown() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Second ki boundary par tick karo taaki seconds digit stream
    // ke countdown ke saath-saath badle.
    let timer: ReturnType<typeof setInterval> | undefined;
    const align = setTimeout(
      () => {
        setNow(Date.now());
        timer = setInterval(() => setNow(Date.now()), 1000);
      },
      1000 - (Date.now() % 1000),
    );
    return () => {
      clearTimeout(align);
      if (timer) clearInterval(timer);
    };
  }, []);

  const remainingMs = Math.max(0, COUNTDOWN_TARGET_MS - now);
  const totalSeconds = Math.floor(remainingMs / 1000);
  const units = [
    { value: Math.floor(totalSeconds / 86400), label: "Days" },
    { value: Math.floor(totalSeconds / 3600) % 24, label: "Hours" },
    { value: Math.floor(totalSeconds / 60) % 60, label: "Minutes" },
    { value: totalSeconds % 60, label: "Seconds" },
  ];

  return (
    <section
      className="mt-8 rounded-[var(--radius)] bg-[var(--surface)] p-4"
      aria-label="Avengers: Secret Wars countdown"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-display text-sm font-bold tracking-wide">
          Avengers: Secret Wars Countdown
        </h2>
        <p className="shrink-0 text-sm text-[var(--dim)]">
          17 Dec 2027, 12:00 AM IST
        </p>
      </div>
      {remainingMs > 0 ? (
        <div className="mt-3 grid grid-cols-4 gap-2 text-center">
          {units.map((unit) => (
            <div key={unit.label}>
              <p className="font-display text-3xl font-black leading-none text-[var(--hero)] sm:text-4xl">
                <RollingText
                  text={String(unit.value).padStart(2, "0")}
                  label={`${unit.value} ${unit.label.toLowerCase()}`}
                />
              </p>
              <p className="mt-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                {unit.label}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <p className="font-display mt-3 text-center text-3xl font-black text-[var(--hero)]">
          It&apos;s here!
        </p>
      )}
    </section>
  );
}

interface Burst {
  delta: number;
  key: number;
}

export function App() {
  const queryClient = useQueryClient();
  // Pichhli baar ka count/graph: page khulte hi turant dikhta hai,
  // "Loading count…" wala pal hi nahi aata. Server ka taaza jawab
  // aate hi ye usse badal jata hai.
  const [cachedStats] = useState(() => readStatsCache());
  const stats = useQuery({
    queryKey: ["stats"],
    queryFn: () => api.getStats({}),
    refetchInterval: 1000,
    refetchOnWindowFocus: true,
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshStats({}),
    onError: () => {},
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["stats"] }),
  });

  const fetched = stats.data?.current ?? null;
  const serverHistory = stats.data?.history;
  // Server aur cache dono ke points milao: public copy par server
  // history sync ke samay ki purani ho sakti hai, cache me uske
  // baad ke taaze points hote hain. Sirf server wali lene se graph
  // aur growth old stat par atak jate the.
  const history = useMemo(() => {
    const seen = new Set<string>();
    return [...(cachedStats?.history ?? []), ...(serverHistory ?? [])]
      .filter((p) => {
        const key = `${p.t}:${p.subscribers}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.t.localeCompare(b.t))
      .slice(-1500);
  }, [serverHistory, cachedStats]);

  // Ek baar count aa jaye to screen par wahi rahe — koi poll khaali
  // aa jaye to beech me koi loading text na aaye. Shuruaat pichhli
  // baar ke count se hoti hai, taaki khulte hi number dikhe. Server
  // se purana snapshot aaye (public copy) to wo taaze cache/sticky
  // ko kabhi peeche na le jaye — wahi "old stat" wala bug tha.
  const [sticky, setSticky] = useState<typeof fetched>(
    () => cachedStats?.current ?? null,
  );
  useEffect(() => {
    if (!fetched) return;
    setSticky((prev) =>
      !prev ||
      new Date(fetched.fetched_at).getTime() >=
        new Date(prev.fetched_at).getTime()
        ? fetched
        : prev,
    );
  }, [fetched]);
  const serverCurrent =
    fetched &&
    (!sticky ||
      new Date(fetched.fetched_at).getTime() >=
        new Date(sticky.fetched_at).getTime())
      ? fetched
      : sticky;

  // Server se purana count aaye (public read-only copy par aisa hua
  // tha — 286 atka raha jab asal 326 tha, aur 25 Dec 2026 ko phir
  // old stats dikhe) to browser khud live source se taaza numbers
  // lata hai: subscribers, channel views, videos aur dono live
  // streams ke view counts. Server taaza ho to ye fallback chalta
  // hi nahi. Page khulte hi cache purana ho to pehla direct fetch
  // server ke jawab ka intezaar kiye bina turant chalta hai.
  const [direct, setDirect] = useState<{
    subscribers: number;
    channelViews: number;
    videos: number;
    liveViews: { horizontal: number; vertical: number } | null;
    fetched_at: string;
  } | null>(null);
  const directAttemptRef = useRef(0);
  const serverFetchedAt = serverCurrent?.fetched_at ?? null;
  const serverChannelFetchedAt =
    serverCurrent?.channel_fetched_at ?? serverFetchedAt;
  // Server jawab dena band kar de tab bhi stale check chalta rahe.
  const [directTick, setDirectTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setDirectTick((t) => t + 1), 5_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const stale =
      serverFetchedAt === null ||
      Date.now() - new Date(serverFetchedAt).getTime() > STALE_AFTER_MS ||
      serverChannelFetchedAt === null ||
      Date.now() - new Date(serverChannelFetchedAt).getTime() >
        CHANNEL_STALE_AFTER_MS;
    if (!stale) return;
    // Source ki limit 100 requests/hour/IP hai: pehla direct fetch
    // turant, uske baad har 40s me (90/hour) — har 5s par fetch karne
    // se viewer ki quota ~8 minute me khatam ho jati thi aur count
    // phir atak jata tha.
    if (Date.now() - directAttemptRef.current < 40_000) return;
    directAttemptRef.current = Date.now();
    const num = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0
        ? Math.round(v)
        : null;
    const fetchCounters = (url: string) =>
      fetch(url, { headers: { accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error("bad"))))
        .then((body: unknown) => {
          const counters = (body as { counters?: unknown } | null)
            ?.counters as { api?: unknown; estimation?: unknown } | undefined;
          return (counters?.api ?? counters?.estimation) as
            | Record<string, unknown>
            | undefined;
        })
        .catch(() => undefined);
    void Promise.all([
      fetchCounters(DIRECT_SOURCE_URL),
      fetchCounters(DIRECT_LONG_VIEWS_URL),
      fetchCounters(DIRECT_SHORT_VIEWS_URL),
    ]).then(([channel, long, short]) => {
      const subscribers = num(channel?.subscriberCount);
      const channelViews = num(channel?.viewCount);
      const videos = num(channel?.videoCount);
      if (subscribers === null || channelViews === null || videos === null) {
        return;
      }
      const horizontal = num(long?.viewCount);
      const vertical = num(short?.viewCount);
      setDirect({
        subscribers,
        channelViews,
        videos,
        liveViews:
          horizontal !== null && vertical !== null
            ? { horizontal, vertical }
            : null,
        fetched_at: new Date().toISOString(),
      });
    });
  }, [serverFetchedAt, serverChannelFetchedAt, stats.dataUpdatedAt, stats.errorUpdatedAt, directTick]);

  const directFresh =
    direct !== null &&
    (!serverCurrent ||
      new Date(direct.fetched_at).getTime() >
        new Date(
          serverCurrent.channel_fetched_at ?? serverCurrent.fetched_at,
        ).getTime() +
          STALE_AFTER_MS);

  // Direct mode me Total Views bhi real-time rakho, server wale
  // baseline tareeke se: channel total + uske baad dono live
  // streams par badhe views, number kabhi peeche nahi. Pehle sirf
  // max(direct channel total, purana server estimate) tha, isliye
  // public par Total Views purane number par atka rehta tha.
  const directBaselineRef = useRef<{
    channelViews: number;
    liveSum: number;
    displayed: number;
  } | null>(null);
  const [directViews, setDirectViews] = useState<number | null>(null);
  useEffect(() => {
    if (!direct || !directFresh) return;
    const liveSum = direct.liveViews
      ? direct.liveViews.horizontal + direct.liveViews.vertical
      : null;
    const baseline = directBaselineRef.current;
    let displayed: number;
    if (!baseline || liveSum === null) {
      displayed = Math.max(direct.channelViews, serverCurrent?.views ?? 0);
      if (liveSum !== null) {
        directBaselineRef.current = {
          channelViews: direct.channelViews,
          liveSum: liveSum - Math.max(0, displayed - direct.channelViews),
          displayed,
        };
      }
    } else if (baseline.channelViews !== direct.channelViews) {
      displayed = Math.max(baseline.displayed, direct.channelViews);
      directBaselineRef.current = {
        channelViews: direct.channelViews,
        liveSum: liveSum - Math.max(0, displayed - direct.channelViews),
        displayed,
      };
    } else {
      displayed = Math.max(
        baseline.displayed,
        direct.channelViews + Math.max(0, liveSum - baseline.liveSum),
      );
      directBaselineRef.current = { ...baseline, displayed };
    }
    setDirectViews(displayed);
    // serverCurrent sirf pehle anchor ke liye hai; uske har poll par
    // baseline dobara nahi banana.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [direct, directFresh]);

  const current =
    direct && directFresh
      ? {
          subscribers: direct.subscribers,
          views:
            directViews ??
            Math.max(direct.channelViews, serverCurrent?.views ?? 0),
          videos: direct.videos,
          live_views: direct.liveViews ?? serverCurrent?.live_views ?? null,
          watching: serverCurrent?.watching ?? null,
          fetched_at: direct.fetched_at,
          channel_fetched_at: direct.fetched_at,
        }
      : serverCurrent;

  // Long/Short views ek baar aa jayein to screen par rahein — kisi
  // poll me live_views khaali aa jaye (public copy par aisa hua tha)
  // to cards gayab ya "—" na ho jayein. Ye counts sirf badhte hain,
  // isliye purana snapshot inhe peeche bhi na le jaye.
  const [stickyLiveViews, setStickyLiveViews] = useState<{
    horizontal: number;
    vertical: number;
  } | null>(() => cachedStats?.current.live_views ?? null);
  const freshLiveViews = current?.live_views ?? null;
  useEffect(() => {
    if (!freshLiveViews) return;
    setStickyLiveViews((prev) =>
      prev
        ? {
            horizontal: Math.max(prev.horizontal, freshLiveViews.horizontal),
            vertical: Math.max(prev.vertical, freshLiveViews.vertical),
          }
        : freshLiveViews,
    );
  }, [freshLiveViews]);
  const liveViews =
    freshLiveViews && stickyLiveViews
      ? {
          horizontal: Math.max(
            freshLiveViews.horizontal,
            stickyLiveViews.horizontal,
          ),
          vertical: Math.max(freshLiveViews.vertical, stickyLiveViews.vertical),
        }
      : (freshLiveViews ?? stickyLiveViews);

  // Watching counter sirf tab dikhao jab wo sach me abhi ka ho.
  // Public copy par purana snapshot aaye to ghanton purana watching
  // number "Watching Now" bankar na dikhe — tab "—" sahi hai.
  const [stickyWatching, setStickyWatching] = useState<{
    horizontal: number;
    vertical: number;
  } | null>(() => cachedStats?.current.watching ?? null);
  const [watchingAt, setWatchingAt] = useState<number | null>(() =>
    cachedStats?.current.watching
      ? new Date(cachedStats.current.fetched_at).getTime()
      : null,
  );
  const freshWatching = serverCurrent?.watching ?? null;
  const serverIsLive =
    serverFetchedAt !== null &&
    Date.now() - new Date(serverFetchedAt).getTime() <= 15_000;
  useEffect(() => {
    if (freshWatching && serverIsLive) {
      setStickyWatching(freshWatching);
      setWatchingAt(Date.now());
    }
  }, [freshWatching, serverIsLive]);
  const watching =
    watchingAt !== null && Date.now() - watchingAt <= 120_000
      ? (serverIsLive && freshWatching ? freshWatching : stickyWatching)
      : null;

  // Last downtime server se har poll par aata hai (restart par
  // bahar se update ho jata hai); pehle pal me cache/recorded
  // value dikhti hai.
  const downtime =
    stats.data?.downtime ?? cachedStats?.downtime ?? DEFAULT_DOWNTIME;
  // Studio numbers (channel watchtime + Long stream stats) server se
  // aate hain (Studio check par bahar se update hote hain); pehle pal
  // me cache/default.
  const studio = stats.data?.studio ?? cachedStats?.studio ?? DEFAULT_STUDIO;

  // Taaza count browser me save karte raho, taaki agli baar page
  // khulte hi wahi turant dikhe. Har second likhna fizool hai —
  // subscriber badle tab, warna har 10 second me ek baar.
  const lastCacheWriteRef = useRef(0);
  const lastCachedSubsRef = useRef<number | null>(null);
  useEffect(() => {
    if (!current) return;
    const now = Date.now();
    if (
      now - lastCacheWriteRef.current < 10_000 &&
      lastCachedSubsRef.current === current.subscribers
    ) {
      return;
    }
    lastCacheWriteRef.current = now;
    lastCachedSubsRef.current = current.subscribers;
    writeStatsCache({
      current: {
        ...current,
        live_views: liveViews,
        watching,
      },
      history,
      downtime,
      studio,
    });
  }, [current, liveViews, watching, history, downtime, studio]);

  const [burst, setBurst] = useState<Burst | null>(null);
  const [flashing, setFlashing] = useState(false);
  const prevCountRef = useRef<number | null>(null);
  const [viewsBurst, setViewsBurst] = useState<Burst | null>(null);
  const prevViewsRef = useRef<number | null>(null);

  // Dependency sirf number hai, pura object nahi — warna har second ke
  // poll par effect dobara chalke +N badge ka timer cancel kar deta
  // tha aur badge screen par atka reh jata tha.
  // Page khulte hi pichhla count dikhta hai; pehla taaza number
  // baseline banta hai, taaki band rehne ke dauraan ki growth ek
  // bada +N bankar abhi-abhi ki na lage.
  const hasFresh = stats.dataUpdatedAt !== 0 || direct !== null;
  const subsBaselineRef = useRef(false);
  const subscribers = current?.subscribers ?? null;
  useEffect(() => {
    if (subscribers === null) return;
    if (!subsBaselineRef.current) {
      prevCountRef.current = subscribers;
      if (hasFresh) subsBaselineRef.current = true;
      return;
    }
    const prev = prevCountRef.current;
    prevCountRef.current = subscribers;
    if (prev === null || prev === subscribers) return;
    const delta = subscribers - prev;
    setBurst({ delta, key: Date.now() });
    if (delta > 0) setFlashing(true);
    const timer = setTimeout(() => setBurst(null), 2600);
    return () => clearTimeout(timer);
  }, [subscribers, hasFresh]);

  // Total Views bhi har second check hota hai; badhe to +N dikhao.
  const viewsBaselineRef = useRef(false);
  const totalViews = current?.views ?? null;
  useEffect(() => {
    if (totalViews === null) return;
    if (!viewsBaselineRef.current) {
      prevViewsRef.current = totalViews;
      if (hasFresh) viewsBaselineRef.current = true;
      return;
    }
    const prev = prevViewsRef.current;
    prevViewsRef.current = totalViews;
    if (prev === null || totalViews <= prev) return;
    setViewsBurst({ delta: totalViews - prev, key: Date.now() });
    const timer = setTimeout(() => setViewsBurst(null), 2600);
    return () => clearTimeout(timer);
  }, [totalViews, hasFresh]);

  const gains = useMemo(() => {
    if (!current || history.length === 0) return { today: null, day: null };
    const istDay = (iso: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
        new Date(iso),
      );
    const todayStr = istDay(current.fetched_at);
    const firstToday = history.find((p) => istDay(p.t) === todayStr);
    // "Aaj ka growth" needs a real start-of-day baseline: a point from
    // before today, or tracking that was already running near midnight.
    // On the first day of tracking there is none, so show "—" rather
    // than implying zero growth.
    const hasBaseline =
      history.some((p) => istDay(p.t) < todayStr) ||
      (firstToday !== undefined &&
        new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          hourCycle: "h23",
        }).format(new Date(firstToday.t)) === "00");
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    const aroundDayAgo = [...history]
      .reverse()
      .find((p) => new Date(p.t).getTime() <= dayAgo);
    return {
      today:
        hasBaseline && firstToday
          ? current.subscribers - firstToday.subscribers
          : null,
      day: aroundDayAgo ? current.subscribers - aroundDayAgo.subscribers : null,
    };
  }, [current, history]);

  // Graph ke points tabhi badlo jab history sach me badli ho, aur
  // zyada points ko patla karke rakho — warna har second pura graph
  // dobara banta tha aur phone par screen jhatke khati thi.
  const historySignature =
    history.length === 0
      ? ""
      : `${history.length}:${history[0]?.t}:${history[history.length - 1]?.t}:${history[history.length - 1]?.subscribers}:${current?.subscribers ?? ""}`;
  const chartData = useMemo(() => {
    const points = history.map((p) => ({
      time: new Date(p.t).getTime(),
      subscribers: p.subscribers,
    }));
    // Taaza count history me na ho (public copy par direct fetch se
    // aaya ho) to graph ka aakhri point wahi rakho.
    const lastPoint = points[points.length - 1];
    if (current && (!lastPoint || lastPoint.subscribers !== current.subscribers)) {
      points.push({
        time: new Date(current.fetched_at).getTime(),
        subscribers: current.subscribers,
      });
    }
    const MAX_POINTS = 360;
    if (points.length <= MAX_POINTS) return points;
    const stride = Math.ceil(points.length / MAX_POINTS);
    const thinned = points.filter((_, i) => i % stride === 0);
    const last = points[points.length - 1];
    if (last && thinned[thinned.length - 1] !== last) thinned.push(last);
    return thinned;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historySignature]);
  const chartMin = chartData.length
    ? Math.min(...chartData.map((p) => p.subscribers))
    : 0;
  const chartMax = chartData.length
    ? Math.max(...chartData.map((p) => p.subscribers))
    : 0;

  const milestone = current ? nextMilestone(current.subscribers) : null;
  const milestoneFrom = current ? prevMilestone(current.subscribers) : 0;
  const milestonePct =
    current && milestone
      ? Math.min(
          100,
          Math.max(
            0,
            ((current.subscribers - milestoneFrom) /
              (milestone - milestoneFrom)) *
              100,
          ),
        )
      : 0;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-2xl px-4 pb-10">
        {/* Channel identity */}
        <div className="flex items-center gap-3 pt-5">
          <a
            href={CHANNEL_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="Open Priyesh Marvel Verse YouTube channel"
            className="shrink-0"
          >
            <img
              src={avatarUrl}
              alt="Priyesh Marvel Verse channel logo"
              className="h-14 w-14 rounded-full border-2 border-[var(--border)] object-cover"
            />
          </a>
          <div className="min-w-0 flex-1">
            <p className="font-display truncate text-lg font-bold tracking-wide">
              Priyesh Marvel Verse
            </p>
            <p className="truncate text-sm text-[var(--dim)]">
              @priyesh.marvelverse
            </p>
          </div>
          <span className="flex items-center gap-1.5 rounded-full bg-[var(--live)] px-2.5 py-1 text-xs font-bold tracking-widest text-white">
            <span className="live-dot inline-block h-2 w-2 rounded-full bg-white" />
            LIVE
          </span>
        </div>

        {/* Hero count */}
        <section className="relative pt-8 text-center" aria-live="off">
          <p className="text-sm font-semibold tracking-wide text-[var(--dim)]">
            Subscribers Right Now
          </p>

          <div className="relative inline-block">
            {burst && burst.delta > 0 && (
              <span
                key={`sparks-${burst.key}`}
                className="pointer-events-none absolute left-1/2 top-1/2"
                aria-hidden="true"
              >
                {SPARKS.map((s, i) => (
                  <span
                    key={i}
                    className="spark absolute rounded-full bg-[var(--accent)]"
                    style={
                      {
                        width: s.size,
                        height: s.size,
                        animationDelay: `${s.delay}ms`,
                        "--dx": `${s.dx}px`,
                        "--dy": `${s.dy}px`,
                      } as React.CSSProperties
                    }
                  />
                ))}
              </span>
            )}
            {burst && (
              <span
                key={`burst-${burst.key}`}
                role="status"
                className={`burst font-display pointer-events-none absolute -top-2 right-0 translate-x-full pl-2 text-2xl font-black sm:text-3xl ${
                  burst.delta > 0 ? "text-[var(--accent)]" : "text-[var(--live)]"
                }`}
              >
                {burst.delta > 0 ? `+${burst.delta}` : burst.delta}
              </span>
            )}

            {current ? (
              <p
                onAnimationEnd={() => setFlashing(false)}
                className={`font-display text-[clamp(4.5rem,22vw,9rem)] font-black leading-none text-[var(--hero)] ${
                  flashing ? "hero-flash" : ""
                }`}
                style={{ textShadow: "0 0 18px var(--glow)" }}
              >
                <Odometer value={current.subscribers} />
              </p>
            ) : stats.isPending ? (
              // Sirf pehli baar, jab pichhla count bhi save nahi hai:
              // loading text ke bajaye khaali jagah, number jitni hi
              // unchi, taaki count aane par layout na hile.
              <p
                aria-label="Subscriber count"
                className="font-display text-[clamp(4.5rem,22vw,9rem)] font-black leading-none text-[var(--dim)]"
              >
                —
              </p>
            ) : (
              <p className="font-display py-6 text-4xl font-bold text-[var(--dim)]">
                Count unavailable
              </p>
            )}
          </div>

          {/* Refresh har second background me hota hai — screen par
              uska koi text nahi dikhta, sirf count badalta hai. */}
          <div className="mt-4 flex flex-col items-center gap-1">
            <button
              type="button"
              onClick={() => refresh.mutate()}
              disabled={refresh.isPending}
              aria-label="Refresh now"
              className="mt-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-sm font-semibold text-[var(--text)] disabled:opacity-50"
            >
              Refresh now
            </button>
          </div>
        </section>

        {/* Secret Wars countdown — stream wala hi countdown */}
        <SecretWarsCountdown />

        {/* Milestone */}
        {current && milestone && (
          <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-display text-sm font-bold tracking-wide">
                Next Milestone
              </h2>
              <p className="text-sm text-[var(--dim)]">
                <span className="font-display font-bold text-[var(--text)]">
                  <RollingText text={inr.format(milestone)} />
                </span>{" "}
                only{" "}
                <span className="font-bold text-[var(--accent)]">
                  <RollingText
                    text={inr.format(milestone - current.subscribers)}
                  />
                </span>{" "}
                to go!
              </p>
            </div>
            <div
              className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--border)]"
              role="progressbar"
              aria-valuenow={Math.round(milestonePct)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${Math.round(milestonePct)} percent of the way to ${inr.format(milestone)} subscribers`}
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-700"
                style={{ width: `${milestonePct}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-[var(--dim)]">
              <RollingText text={`${milestonePct.toFixed(1)}%`} /> of the
              way from <RollingText text={inr.format(milestoneFrom)} /> to{" "}
              <RollingText text={inr.format(milestone)} />
            </p>
          </section>
        )}

        {/* Secondary stats */}
        {current && (
          <section className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard
              label="Total Views (Live)"
              value={inr.format(current.views)}
              burst={viewsBurst}
            />
            <StatCard label="Videos" value={inr.format(current.videos)} />
            <StatCard
              label="Growth Today"
              value={
                gains.today === null
                  ? "—"
                  : `${gains.today > 0 ? "+" : ""}${inr.format(gains.today)}`
              }
            />
            <StatCard
              label="Last 24 Hours"
              value={
                gains.day === null
                  ? "—"
                  : `${gains.day > 0 ? "+" : ""}${inr.format(gains.day)}`
              }
            />
          </section>
        )}

        {/* Dono live streams ke abhi ke views — yahi Total Views ko
            har second real-time rakhte hain. Cards hamesha dikhte
            hain (public link par bhi); count abhi na aaya ho to
            "—" dikhta hai, card gayab nahi hota. */}
        {current && (
          <section className="mt-3 grid grid-cols-2 gap-3">
            <StatCard
              label={
                <>
                  <span className="live-dot mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--live)] align-middle" />
                  Long Watching Now
                </>
              }
              value={watching ? inr.format(watching.horizontal) : "—"}
            />
            <StatCard
              label={
                <>
                  <span className="live-dot mr-1.5 inline-block h-2 w-2 rounded-full bg-[var(--live)] align-middle" />
                  Short Watching Now
                </>
              }
              value={watching ? inr.format(watching.vertical) : "—"}
            />
          </section>
        )}

        {current && (
          <section className="mt-3 grid grid-cols-2 gap-3">
            <StatCard
              label="Long Live Views (Total So Far)"
              value={
                liveViews ? inr.format(liveViews.horizontal) : "—"
              }
            />
            <StatCard
              label="Short Live Views (Total So Far)"
              value={liveViews ? inr.format(liveViews.vertical) : "—"}
            />
          </section>
        )}

        <LiveChat />

        {/* Growth chart */}
        <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
          <h2 className="font-display text-sm font-bold tracking-wide">
            Subscriber Growth
          </h2>
          {chartData.length >= 2 ? (
            <div className="mt-2 h-44">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={chartData}
                  margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
                >
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <XAxis
                    dataKey="time"
                    type="number"
                    scale="time"
                    domain={["dataMin", "dataMax"]}
                    tick={{ fill: "var(--dim)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={{ stroke: "var(--border)" }}
                    tickFormatter={(t: number) =>
                      new Intl.DateTimeFormat("en-IN", {
                        timeZone: "Asia/Kolkata",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(new Date(t))
                    }
                    minTickGap={48}
                  />
                  <YAxis
                    domain={[
                      Math.max(0, chartMin - Math.max(1, Math.ceil((chartMax - chartMin) * 0.2))),
                      chartMax + Math.max(1, Math.ceil((chartMax - chartMin) * 0.2)),
                    ]}
                    tick={{ fill: "var(--dim)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    width={40}
                    allowDecimals={false}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      borderRadius: 10,
                      color: "var(--text)",
                      fontSize: 13,
                    }}
                    labelFormatter={(t) =>
                      new Intl.DateTimeFormat("en-IN", {
                        timeZone: "Asia/Kolkata",
                        day: "numeric",
                        month: "short",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(new Date(Number(t)))
                    }
                    formatter={(value) => [
                      inr.format(Number(value)),
                      "Subscribers",
                    ]}
                  />
                  <Line
                    type="stepAfter"
                    dataKey="subscribers"
                    stroke="var(--accent)"
                    strokeWidth={2.5}
                    dot={false}
                    activeDot={{ r: 4 }}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--dim)]">
              The graph is building — growth will appear here as new count
              points come in.
            </p>
          )}
        </section>

        {/* Full stats — sab public data se */}
        {current && (
          <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <h2 className="font-display text-sm font-bold tracking-wide">
              Full Stats
            </h2>
            <dl className="mt-2 divide-y divide-[var(--border)]">
              <StatRow label="Subscribers" value={inr.format(current.subscribers)} />
              <StatRow label="Total Views (Live)" value={inr.format(current.views)} />
              <StatRow label="Videos" value={inr.format(current.videos)} />
              <StatRow
                label="Long Live Views (Total So Far)"
                value={liveViews ? inr.format(liveViews.horizontal) : "—"}
              />
              <StatRow
                label="Short Live Views (Total So Far)"
                value={liveViews ? inr.format(liveViews.vertical) : "—"}
              />
              <StatRow
                label="Both Live Views Total"
                value={
                  liveViews
                    ? inr.format(liveViews.horizontal + liveViews.vertical)
                    : "—"
                }
              />
              <StatRow
                label="Long Watching Now"
                value={watching ? inr.format(watching.horizontal) : "—"}
              />
              <StatRow
                label="Short Watching Now"
                value={watching ? inr.format(watching.vertical) : "—"}
              />
              <StatRow
                label="Total Watching Now"
                value={
                  watching
                    ? inr.format(watching.horizontal + watching.vertical)
                    : "—"
                }
              />
              <StatRow
                label="Growth Today"
                value={
                  gains.today === null
                    ? "—"
                    : `${gains.today > 0 ? "+" : ""}${inr.format(gains.today)}`
                }
              />
              <StatRow
                label="Growth Last 24 Hours"
                value={
                  gains.day === null
                    ? "—"
                    : `${gains.day > 0 ? "+" : ""}${inr.format(gains.day)}`
                }
              />
              {milestone && (
                <StatRow
                  label={
                    <>
                      Next Milestone{" "}
                      <RollingText text={inr.format(milestone)} />
                    </>
                  }
                  value={`${inr.format(milestone - current.subscribers)} to go`}
                />
              )}
              <StatRow
                label="Total Watchtime (Channel Lifetime)"
                value={`${studio.channel_watchtime_lifetime_hours.toLocaleString("en-IN", { maximumFractionDigits: 1 })} hours`}
              />
              <StatRow
                label="Watchtime Last 28 Days"
                value={`${studio.channel_watchtime_28d_hours.toLocaleString("en-IN", { maximumFractionDigits: 1 })} hours`}
              />
              <StatRow
                label="Long Stream Watchtime"
                value={`${studio.long_watchtime_hours.toLocaleString("en-IN", { maximumFractionDigits: 1 })} hours`}
              />
              <StatRow
                label="Long Views Since Uploaded (Studio Processed)"
                value={studio.long_views}
              />
              <StatRow
                label="Long Subscribers Gained (Studio)"
                value={`${studio.long_subscribers_gained > 0 ? "+" : ""}${inr.format(studio.long_subscribers_gained)}`}
              />
              <StatRow
                label="Long 48 Hour Views (Studio)"
                value={inr.format(studio.long_views_48h)}
              />
              <StatRow
                label="Total Impressions (Long Stream)"
                value={studio.long_impressions}
              />
            </dl>
            <p className="mt-2 text-xs text-[var(--dim)]">
              Watchtime and the Long stream stats come from YouTube
              Studio, processed through <RollingText text={studio.processed_through} />.
              Studio numbers update with a delay, so they do not change
              instantly like the other stats.
            </p>
          </section>
        )}

        {/* Monetization eligibility — subscribers live count se,
            watchtime Studio ke channel total se (lifetime lagbhag
            last 365 days ke barabar hai). Shorts views ka data
            tracker ke paas nahi hai, isliye wo sirf alternative
            ke roop me likha hai, progress nahi dikhaya. */}
        {current && (
          <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <h2 className="font-display text-sm font-bold tracking-wide">
              Monetization Eligibility
            </h2>
            <EligibilityLevel
              title="Level 1"
              subscribers={current.subscribers}
              subscriberGoal={500}
              watchtimeHours={studio.channel_watchtime_lifetime_hours}
              watchtimeGoal={3000}
              shortsAlternative="3M Shorts views in the last 90 days"
            />
            <EligibilityLevel
              title="Full Monetization"
              subscribers={current.subscribers}
              subscriberGoal={1000}
              watchtimeHours={studio.channel_watchtime_lifetime_hours}
              watchtimeGoal={4000}
              shortsAlternative="10M Shorts views in the last 90 days"
              className="mt-5 border-t border-[var(--border)] pt-4"
            />
            <p className="mt-4 text-xs text-[var(--dim)]">
              Watchtime is the channel total from YouTube Studio,
              processed through <RollingText text={studio.processed_through} /> — about the
              same as the last 365 days. Studio numbers update with a
              delay.
            </p>
          </section>
        )}

        {/* Last downtime — server se aata hai, stream restart par
            bahar se updateDowntime action se auto update hota hai */}
        <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
          <h2 className="font-display text-sm font-bold tracking-wide">
            Stream Last Downtime
          </h2>
          <dl className="mt-2 divide-y divide-[var(--border)]">
            <StatRow
              label="Last Stopped"
              value={
                downtime.stopped_at
                  ? `${downtime.stopped_approx ? "About " : ""}${formatIst(downtime.stopped_at, !downtime.stopped_approx)}`
                  : "—"
              }
            />
            <StatRow
              label="Back Live"
              value={formatIst(downtime.back_live_at, true)}
            />
            <StatRow label="Gap" value={formatGap(downtime)} />
          </dl>
          {(downtime.stopped_approx || downtime.gap_upper_bound) && (
            <p className="mt-2 text-xs text-[var(--dim)]">
              The exact stop second was not recorded for this restart, so
              the stopped time is approximate and the gap is an upper
              bound.
            </p>
          )}
        </section>

        {/* Live links */}
        <section className="mt-4 grid grid-cols-2 gap-3">
          <a
            href={LIVE_HORIZONTAL_URL}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius)] bg-[var(--live)] px-3 py-2.5 text-center text-sm font-bold text-white"
          >
            <span className="live-dot inline-block h-2 w-2 shrink-0 rounded-full bg-white" />
            Watch Horizontal Live
          </a>
          <a
            href={LIVE_VERTICAL_URL}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-center text-sm font-bold text-[var(--text)]"
          >
            <span className="live-dot inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--live)]" />
            Watch Vertical Live
          </a>
        </section>

        <p className="mt-6 text-center text-xs text-[var(--dim)]">
          Counts come from YouTube public data. Total Views updates with
          both live streams' growing views; YouTube's channel total updates
          with a delay, so this is its live estimate.
        </p>
      </main>
    </div>
  );
}

function StatRow({
  label,
  value,
}: {
  label: React.ReactNode;
  value: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="text-sm text-[var(--dim)]">{label}</dt>
      <dd className="font-display text-base font-bold">
        <RollingText text={value} />
      </dd>
    </div>
  );
}

function formatHours(hours: number): string {
  return hours.toLocaleString("en-IN", { maximumFractionDigits: 1 });
}

function EligibilityLevel({
  title,
  subscribers,
  subscriberGoal,
  watchtimeHours,
  watchtimeGoal,
  shortsAlternative,
  className,
}: {
  title: string;
  subscribers: number;
  subscriberGoal: number;
  watchtimeHours: number;
  watchtimeGoal: number;
  shortsAlternative: string;
  className?: string;
}) {
  const subscribersLeft = Math.max(0, subscriberGoal - subscribers);
  const watchtimeLeft = Math.max(0, watchtimeGoal - watchtimeHours);
  const complete = subscribersLeft === 0 && watchtimeLeft === 0;
  return (
    <div className={className ?? "mt-3"}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-sm font-bold">{title}</h3>
        <span
          className={
            complete
              ? "rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-xs font-bold text-[var(--on-accent)]"
              : "rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs font-bold text-[var(--dim)]"
          }
        >
          {complete ? "Requirements met" : "In progress"}
        </span>
      </div>
      <EligibilityProgress
        label="Subscribers"
        currentText={inr.format(subscribers)}
        goalText={inr.format(subscriberGoal)}
        remainingText={
          subscribersLeft === 0
            ? "Complete"
            : `${inr.format(subscribersLeft)} to go`
        }
        pct={Math.min(100, (subscribers / subscriberGoal) * 100)}
      />
      <EligibilityProgress
        label="Watchtime (last 365 days)"
        currentText={`${formatHours(watchtimeHours)} hours`}
        goalText={`${formatHours(watchtimeGoal)} hours`}
        remainingText={
          watchtimeLeft === 0
            ? "Complete"
            : `${formatHours(watchtimeLeft)} hours to go`
        }
        pct={Math.min(100, (watchtimeHours / watchtimeGoal) * 100)}
      />
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        The watchtime goal can also be met with{" "}
        <RollingText text={shortsAlternative} />.
      </p>
    </div>
  );
}

function EligibilityProgress({
  label,
  currentText,
  goalText,
  remainingText,
  pct,
}: {
  label: string;
  currentText: string;
  goalText: string;
  remainingText: string;
  pct: number;
}) {
  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="text-[var(--dim)]">{label}</span>
        <span className="shrink-0">
          <span className="font-display font-bold">
            <RollingText text={currentText} />
          </span>
          <span className="text-[var(--dim)]">
            {" / "}
            <RollingText text={goalText} />
          </span>
        </span>
      </div>
      <div
        className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[var(--border)]"
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={`${label}: ${currentText} of ${goalText}, ${remainingText}`}
      >
        <div
          className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        <RollingText text={`${pct.toFixed(1)}%`} /> ·{" "}
        <span className="font-bold text-[var(--accent)]">
          <RollingText text={remainingText} />
        </span>
      </p>
    </div>
  );
}

function StatCard({
  label,
  value,
  burst,
}: {
  label: React.ReactNode;
  value: string;
  burst?: Burst | null;
}) {
  return (
    <div className="relative rounded-[var(--radius)] bg-[var(--surface)] p-3.5">
      <p className="text-xs font-semibold text-[var(--dim)]">{label}</p>
      <p className="font-display mt-1 truncate text-xl font-bold">
        <span className={burst ? "views-flash" : undefined}>
          <RollingText text={value} />
        </span>
      </p>
      {burst && (
        <span
          key={burst.key}
          role="status"
          className="burst font-display pointer-events-none absolute right-3 top-2 text-sm font-black text-[var(--accent)]"
        >
          +{inr.format(burst.delta)}
        </span>
      )}
    </div>
  );
}

const AUTHOR_COLORS = [
  "#e11d48",
  "#2563eb",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
];

function authorColor(author: string): string {
  let hash = 0;
  for (let i = 0; i < author.length; i++) {
    hash = (hash * 31 + author.charCodeAt(i)) >>> 0;
  }
  return AUTHOR_COLORS[hash % AUTHOR_COLORS.length] ?? "#2563eb";
}

/**
 * Dono live streams ki chat (Long/Short tabs) aur chal raha poll —
 * YouTube se direct aate hain, sirf padhne ke liye.
 */
function LiveChat() {
  // Pichhli chat page khulte hi dikhti hai; server ka taaza jawab
  // aate hi wahi chalti hai, beech me "Loading chat…" nahi aata.
  const [cachedChat] = useState(() => readChatCache());
  const chat = useQuery({
    queryKey: ["live-chat"],
    queryFn: () => api.getLiveChat({}),
    refetchInterval: 1000,
    refetchOnWindowFocus: true,
  });
  const [tab, setTab] = useState<"long" | "short">("long");
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  // Public copy par server chat khaali/purani aa sakti hai; tab
  // save ki hui taaza chat aur chal raha poll hi dikhe, khaali
  // box ya galat "No poll running" nahi. Cache wala poll 5 minute
  // se purana ho to readChatCache use pehle hi hata deta hai.
  const serverChatEmpty =
    chat.data !== undefined &&
    chat.data.long.length === 0 &&
    chat.data.short.length === 0;
  const cachedChatCount =
    (cachedChat?.long.length ?? 0) + (cachedChat?.short.length ?? 0);
  const useCachedChat =
    !chat.data || (serverChatEmpty && cachedChatCount > 0);
  const messages = useCachedChat
    ? (cachedChat?.[tab] ?? [])
    : (chat.data?.[tab] ?? []);
  const polls = useCachedChat ? cachedChat?.polls : chat.data?.polls;
  const lastId = messages[messages.length - 1]?.id;

  // Taaza chat save karte raho taaki agli baar khulte hi dikhe;
  // naya message aaye tab, warna har 10 second me ek baar.
  const lastChatWriteRef = useRef(0);
  const lastChatIdsRef = useRef("");
  useEffect(() => {
    if (!chat.data) return;
    const ids = `${chat.data.long[chat.data.long.length - 1]?.id ?? ""}:${chat.data.short[chat.data.short.length - 1]?.id ?? ""}`;
    const now = Date.now();
    if (ids === lastChatIdsRef.current && now - lastChatWriteRef.current < 10_000) {
      return;
    }
    lastChatIdsRef.current = ids;
    lastChatWriteRef.current = now;
    writeChatCache(chat.data);
  }, [chat.data]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [lastId, tab]);

  return (
    <>
      <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <h2 className="font-display text-sm font-bold tracking-wide">
          Live Poll
        </h2>
        {polls?.long || polls?.short ? (
          <>
            {polls.long && <PollResult label="Long" poll={polls.long} />}
            {polls.short && <PollResult label="Short" poll={polls.short} />}
          </>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">No poll running</p>
        )}
      </section>

      <section className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold tracking-wide">
            Live Chat
          </h2>
          <div
            className="flex rounded-full border border-[var(--border)] p-0.5"
            role="tablist"
            aria-label="Choose chat"
          >
            {(
              [
                ["long", "Long"],
                ["short", "Short"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  stickRef.current = true;
                }}
                className={`min-h-9 rounded-full px-4 text-sm font-bold ${
                  tab === key
                    ? "bg-[var(--live)] text-white"
                    : "text-[var(--dim)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
          className="mt-3 h-72 overflow-y-auto pr-1"
          aria-label={`${tab === "long" ? "Long" : "Short"} live chat messages`}
        >
          {messages.length === 0 ? (
            // Pehla jawab aane tak khaali jagah (box ki unchai fix
            // hai, layout nahi hilta); jawab ke baad bhi koi message
            // na ho tabhi ye text dikhta hai.
            chat.isPending ? null : (
              <p className="py-8 text-center text-sm text-[var(--dim)]">
                No messages in chat yet.
              </p>
            )
          ) : (
            <ul className="flex flex-col gap-2.5">
              {messages.map((m) => (
                <li key={m.id} className="flex items-start gap-2">
                  <span
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black text-white"
                    style={{ backgroundColor: authorColor(m.author) }}
                  >
                    {(m.author.replace(/^@/, "")[0] ?? "?").toUpperCase()}
                  </span>
                  <p className="min-w-0 text-sm leading-snug">
                    <span
                      className="font-bold"
                      style={{ color: authorColor(m.author) }}
                    >
                      {m.author}
                    </span>{" "}
                    <span className="text-xs text-[var(--dim)]">
                      {new Intl.DateTimeFormat("en-IN", {
                        timeZone: "Asia/Kolkata",
                        hour: "numeric",
                        minute: "2-digit",
                      }).format(new Date(m.at))}
                    </span>
                    {m.amount && (
                      <span className="ml-1.5 rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-black text-[var(--on-accent)]">
                        {m.amount}
                      </span>
                    )}
                    <span className="block break-words">{m.text}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

      </section>
    </>
  );
}

function PollResult({
  label,
  poll,
}: {
  label: string;
  poll: {
    question: string;
    choices: Array<{ text: string; percent: number | null }>;
    total_votes: string | null;
  };
}) {
  return (
    <div className="mt-3">
      <p className="text-sm">
        <span className="font-display font-bold text-[var(--live)]">
          {label}
        </span>{" "}
        <span className="font-semibold">{poll.question}</span>
        {poll.total_votes && (
          <span className="text-[var(--dim)]">
            {" · "}
            <RollingText text={poll.total_votes} />
          </span>
        )}
      </p>
      <ul className="mt-2 flex flex-col gap-2">
        {poll.choices.map((choice, i) => (
          <li key={i}>
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="min-w-0 truncate">{choice.text}</span>
              <span className="font-display shrink-0 font-bold">
                {choice.percent === null ? (
                  "—"
                ) : (
                  <RollingText text={`${choice.percent}%`} />
                )}
              </span>
            </div>
            <div
              className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--border)]"
              role="progressbar"
              aria-valuenow={choice.percent ?? 0}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${choice.text} ${choice.percent ?? 0} percent`}
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-700"
                style={{ width: `${choice.percent ?? 0}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
