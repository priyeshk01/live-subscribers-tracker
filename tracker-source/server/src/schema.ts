// Drizzle schema for this space.
//
// snapshots: the channel's public counts, written by the refresh path
// only when a count changes or about once a minute, so the 1-second
// live poll does not flood the DB. The latest row is the last known
// count; the series is the growth history.
//
// stream_downtime: one row with the countdown stream's latest
// downtime (when it stopped, when it came back live, and the gap).
// Written from outside through the updateDowntime action whenever
// the stream restarts, so the page always shows the latest restart
// instead of a hard-coded one. stopped_at/gap_seconds stay nullable
// for restarts where only the back-live time was recorded, and the
// approx flags mark values that are estimates ("about 11:35 PM",
// "under 90 seconds") rather than exact recorded seconds.
//
// view_baseline: one row anchoring the real-time Total Views estimate.
// YouTube's channel view total updates in delayed batches, while each
// live stream's own view count ticks up in near real time, so the
// displayed total is channelViews + (liveViewsNow - liveViewsAtBaseline),
// kept monotonic in displayedViews. When the channel total itself
// updates, the baseline re-anchors so views are never double-counted
// or lost.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  subscriberCount: integer("subscriber_count").notNull(),
  viewCount: integer("view_count").notNull(),
  videoCount: integer("video_count").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const viewBaseline = sqliteTable("view_baseline", {
  id: integer("id").primaryKey(),
  channelViews: integer("channel_views").notNull(),
  liveViews: integer("live_views").notNull(),
  displayedViews: integer("displayed_views").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const streamDowntime = sqliteTable("stream_downtime", {
  id: integer("id").primaryKey(),
  stoppedAt: integer("stopped_at", { mode: "timestamp_ms" }),
  stoppedApprox: integer("stopped_approx").notNull().default(0),
  backLiveAt: integer("back_live_at", { mode: "timestamp_ms" }).notNull(),
  gapSeconds: integer("gap_seconds"),
  gapUpperBound: integer("gap_upper_bound").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// studio_stats: one row with the YouTube Studio numbers — the Long
// stream's (watchtime hours, views, subscribers gained, 48-hour
// views, impressions) and the channel's total watchtime (lifetime
// and last 28 days, kept separate from the Long stream's own
// watchtime) — written from outside through updateStudioStats
// whenever Studio is checked, so the page shows the latest Studio
// figures instead of hard-coded ones. Views/impressions are display
// strings because Studio itself rounds them ("38.0K", "2.3L").
// Channel watchtime columns stay nullable: rows written before they
// existed fall back to the last checked Studio values.
export const studioStats = sqliteTable("studio_stats", {
  id: integer("id").primaryKey(),
  channelWatchtimeLifetimeHours: real("channel_watchtime_lifetime_hours"),
  channelWatchtime28dHours: real("channel_watchtime_28d_hours"),
  longWatchtimeHours: real("long_watchtime_hours").notNull(),
  longViews: text("long_views").notNull(),
  longSubscribersGained: integer("long_subscribers_gained").notNull(),
  longViews48h: integer("long_views_48h").notNull(),
  longImpressions: text("long_impressions").notNull(),
  processedThrough: text("processed_through").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
