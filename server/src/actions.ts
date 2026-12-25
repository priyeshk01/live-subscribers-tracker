import {
  defineAction,
  refreshEach,
  refreshStatus,
  refreshStatusSchema,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { asc, desc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";

// Priyesh's four active YouTube channels. The expected channel ID is
// verified against the fetched page, so a handle change fails honestly
// instead of showing someone else's count.
const CHANNELS = [
  { key: "gamer", handle: "PriyeshGamerYT", channelId: "UCN2UEarHKj8EvDHiuE55SEA", fallbackTitle: "Priyesh Gamer" },
  { key: "marvel", handle: "priyesh.marvelverse", channelId: "UCuOLREVLaR_ngG1SrS-VdMw", fallbackTitle: "Priyesh Marvel Verse" },
  { key: "rahasya", handle: "RahasyaDuniyaChannel", channelId: "UCiY2WSQEwC-64lEbPvXqGwA", fallbackTitle: "Rahasya Duniya" },
  { key: "stickman", handle: "DarkStickmanTV", channelId: "UCEFv1RNjasGPHgggE_86WvA", fallbackTitle: "Dark Stickman" },
] as const;

type Channel = (typeof CHANNELS)[number];

const REFRESH_KEY = "subs";
// Priyesh asked for updates every 10 seconds; the client polls at 10s and
// the cache goes stale just before that so each poll fetches fresh counts.
const STALE_MS = 8_000;
// Snapshots are only stored when a count changes (plus an hourly heartbeat
// for the growth delta), so 10-second polling doesn't flood the table.
const SNAPSHOT_HEARTBEAT_MS = 60 * 60 * 1000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const channelOut = z.object({
  key: z.string(),
  title: z.string(),
  handle: z.string(),
  url: z.string(),
  subsText: z.string().nullable(),
  subsNumber: z.number().nullable(),
  videoCount: z.number().nullable(),
  avatarUrl: z.string().nullable(),
  delta: z.number().nullable(),
  deltaLabel: z.string().nullable(),
  fetchedAt: z.string().nullable(),
});

export const Actions = {
  getSubs: defineAction({
    description:
      "Returns live subscriber counts for Priyesh's four YouTube channels (Priyesh Gamer, Priyesh Marvel Verse, Rahasya Duniya, Dark Stickman) with the combined total, refreshing from YouTube when the cached counts are stale.",
    request: z.object({}),
    response: z.object({
      channels: z.array(channelOut),
      total: z.number().nullable(),
      totalDelta: z.number().nullable(),
      fetchedAt: z.string().nullable(),
      status: refreshStatusSchema,
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const states = await db.select().from(schema.channelState);
      const oldestCheck =
        states.length === CHANNELS.length
          ? Math.min(...states.map((s) => s.updatedAt.getTime()))
          : null;
      const stale = oldestCheck === null || Date.now() - oldestCheck > STALE_MS;
      if (stale) {
        // A failed refresh keeps the stored counts; the status line says why.
        await refreshAll(ctx).catch(() => undefined);
      }
      return readSubs(ctx);
    },
  }),

  refreshSubs: defineAction({
    description:
      "Fetches fresh subscriber counts for all four of Priyesh's YouTube channels from their public YouTube pages and stores them.",
    request: z.object({}),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx) {
      const status = await refreshAll(ctx);
      ctx.invalidateQueries();
      return { status };
    },
  }),
} satisfies ActionsModule;

async function readSubs(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const states = await db.select().from(schema.channelState);
  const stateByKey = new Map(states.map((s) => [s.key, s]));
  const snaps = await db
    .select()
    .from(schema.snapshots)
    .orderBy(asc(schema.snapshots.fetchedAt));
  const now = Date.now();

  const channels = await Promise.all(
    CHANNELS.map(async (channel) => {
      const mine = snaps.filter((s) => s.channelKey === channel.key);
      const latest = mine[mine.length - 1];
      const state = stateByKey.get(channel.key);

      let delta: number | null = null;
      let deltaLabel: string | null = null;
      if (latest && mine.length > 1) {
        const dayAgo = [...mine].reverse().find((s) => s.fetchedAt.getTime() <= now - DAY_MS);
        const earliest = mine[0];
        if (dayAgo && dayAgo.id !== latest.id) {
          delta = latest.subsNumber - dayAgo.subsNumber;
          deltaLabel = "last 24h";
        } else if (earliest && earliest.id !== latest.id && now - earliest.fetchedAt.getTime() > 60 * 60 * 1000) {
          delta = latest.subsNumber - earliest.subsNumber;
          deltaLabel = "since first check";
        }
      }

      return {
        key: channel.key,
        title: state?.title ?? channel.fallbackTitle,
        handle: channel.handle,
        url: `https://www.youtube.com/@${channel.handle}`,
        subsText: latest?.subsText ?? null,
        subsNumber: latest?.subsNumber ?? null,
        videoCount: latest?.videoCount ?? null,
        avatarUrl: state?.avatarBlobKey ? await ctx.blobs.getUrl(state.avatarBlobKey) : null,
        delta,
        deltaLabel,
        // Last successful check, even when the count itself didn't change.
        fetchedAt: state?.updatedAt.toISOString() ?? latest?.fetchedAt.toISOString() ?? null,
      };
    }),
  );

  channels.sort((a, b) => (b.subsNumber ?? -1) - (a.subsNumber ?? -1));
  const known = channels.filter((c) => c.subsNumber !== null);
  const deltas = channels.filter((c) => c.delta !== null);
  const fetchedTimes = channels
    .map((c) => c.fetchedAt)
    .filter((t): t is string => t !== null)
    .sort();

  return {
    channels,
    total: known.length ? known.reduce((sum, c) => sum + (c.subsNumber ?? 0), 0) : null,
    totalDelta: deltas.length ? deltas.reduce((sum, c) => sum + (c.delta ?? 0), 0) : null,
    fetchedAt: fetchedTimes[fetchedTimes.length - 1] ?? null,
    status: await refreshStatus(ctx, REFRESH_KEY),
  };
}

function refreshAll(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  return refreshEach(ctx, REFRESH_KEY, {
    items: [...CHANNELS],
    itemKey: (channel) => channel.key,
    label: "channels",
    fetch: (channel, signal) => fetchChannel(channel, signal),
    save: async (channel, data) => {
      const now = new Date();
      const [existing] = await db
        .select()
        .from(schema.channelState)
        .where(eq(schema.channelState.key, channel.key))
        .limit(1);

      let avatarBlobKey = existing?.avatarBlobKey ?? null;
      let avatarSourceUrl = existing?.avatarSourceUrl ?? null;
      if (data.avatarUrl && data.avatarUrl !== avatarSourceUrl) {
        const stored = await storeAvatar(ctx, channel.key, data.avatarUrl).catch(() => null);
        if (stored) {
          avatarBlobKey = stored;
          avatarSourceUrl = data.avatarUrl;
        }
      }

      const [latestSnap] = await db
        .select()
        .from(schema.snapshots)
        .where(eq(schema.snapshots.channelKey, channel.key))
        .orderBy(desc(schema.snapshots.fetchedAt))
        .limit(1);
      const countChanged =
        !latestSnap ||
        latestSnap.subsNumber !== data.subsNumber ||
        latestSnap.videoCount !== data.videoCount ||
        now.getTime() - latestSnap.fetchedAt.getTime() > SNAPSHOT_HEARTBEAT_MS;

      await db.batch([
        db
          .insert(schema.channelState)
          .values({
            key: channel.key,
            title: data.title,
            handle: channel.handle,
            avatarBlobKey,
            avatarSourceUrl,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: schema.channelState.key,
            set: { title: data.title, handle: channel.handle, avatarBlobKey, avatarSourceUrl, updatedAt: now },
          }),
        db.delete(schema.snapshots).where(lt(schema.snapshots.fetchedAt, new Date(now.getTime() - RETENTION_MS))),
      ]);
      if (countChanged) {
        await db.insert(schema.snapshots).values({
          channelKey: channel.key,
          subsText: data.subsText,
          subsNumber: data.subsNumber,
          videoCount: data.videoCount,
          fetchedAt: now,
        });
      }
    },
  });
}

interface ChannelData {
  title: string;
  subsText: string;
  subsNumber: number;
  videoCount: number | null;
  avatarUrl: string | null;
}

async function fetchChannel(channel: Channel, signal: AbortSignal): Promise<ChannelData> {
  const res = await fetch(`https://www.youtube.com/@${channel.handle}`, {
    signal,
    headers: {
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
  });
  if (!res.ok) throw new Error(`YouTube returned ${res.status} for @${channel.handle}`);
  const html = await res.text();

  const externalId = html.match(/"externalId":"([^"]+)"/)?.[1];
  if (externalId && externalId !== channel.channelId) {
    throw new Error(`@${channel.handle} no longer points at the expected channel`);
  }

  const label = html.match(
    /"accessibilityLabel":"([0-9][0-9.,]*[KM]?) subscribers(?:, ([0-9][0-9.,]*[KM]?) videos)?"/,
  );
  const subsText = label?.[1];
  if (!subsText) throw new Error(`Subscriber count not found for @${channel.handle}`);

  const title =
    html.match(/property="og:title" content="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ??
    channel.fallbackTitle;
  const avatarUrl = html.match(/property="og:image" content="([^"]+)"/)?.[1] ?? null;

  return {
    title,
    subsText,
    subsNumber: parseCount(subsText),
    videoCount: label?.[2] ? parseCount(label[2]) : null,
    avatarUrl,
  };
}

// YouTube abbreviates counts at 1K+ ("1.23K"); the text is shown as-is and
// this numeric parse only drives totals and milestone math.
function parseCount(text: string): number {
  const clean = text.replace(/,/g, "");
  const match = clean.match(/^([0-9]*\.?[0-9]+)([KM]?)$/);
  if (!match?.[1]) return 0;
  const value = Number.parseFloat(match[1]);
  const multiplier = match[2] === "K" ? 1_000 : match[2] === "M" ? 1_000_000 : 1;
  return Math.round(value * multiplier);
}

async function storeAvatar(ctx: Ctx, key: string, sourceUrl: string): Promise<string> {
  const sized = sourceUrl.replace(/=s[0-9]+-/, "=s176-");
  const res = await fetch(sized, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Avatar fetch returned ${res.status}`);
  const contentType = res.headers.get("content-type") ?? "image/jpeg";
  if (!contentType.startsWith("image/")) throw new Error("Avatar response was not an image");
  const blobKey = `avatar-${key}`;
  await ctx.blobs.put(blobKey, await res.arrayBuffer(), { contentType });
  return blobKey;
}
