DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_count INTEGER NOT NULL,
  view_count INTEGER NOT NULL,
  video_count INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX snapshots_fetched_at_idx ON snapshots (fetched_at);
