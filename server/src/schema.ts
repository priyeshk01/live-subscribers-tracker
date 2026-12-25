import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Latest known identity per channel; only the refresh writes here.
export const channelState = sqliteTable("channel_state", {
  key: text("key").primaryKey(),
  title: text("title").notNull(),
  handle: text("handle").notNull(),
  avatarBlobKey: text("avatar_blob_key"),
  avatarSourceUrl: text("avatar_source_url"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// One row per channel per successful refresh; pruned to 30 days.
export const snapshots = sqliteTable("snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  channelKey: text("channel_key").notNull(),
  subsText: text("subs_text").notNull(),
  subsNumber: integer("subs_number").notNull(),
  videoCount: integer("video_count"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});
