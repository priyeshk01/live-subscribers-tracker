CREATE TABLE stream_downtime (
  id INTEGER PRIMARY KEY,
  stopped_at INTEGER,
  stopped_approx INTEGER NOT NULL DEFAULT 0,
  back_live_at INTEGER NOT NULL,
  gap_seconds INTEGER,
  gap_upper_bound INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
