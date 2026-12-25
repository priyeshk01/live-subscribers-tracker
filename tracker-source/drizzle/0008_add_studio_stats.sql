CREATE TABLE studio_stats (
  id INTEGER PRIMARY KEY,
  long_watchtime_hours REAL NOT NULL,
  long_views TEXT NOT NULL,
  long_subscribers_gained INTEGER NOT NULL,
  long_views_48h INTEGER NOT NULL,
  long_impressions TEXT NOT NULL,
  processed_through TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
