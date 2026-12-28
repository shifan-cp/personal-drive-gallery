-- Keep the private Drive cursor in D1. A complete scan publishes in one batch.
CREATE TABLE gallery_progress (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  job TEXT NOT NULL,
  root TEXT NOT NULL,
  cursor TEXT NOT NULL,
  processed INTEGER NOT NULL,
  page INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
-- One packed ID list per page, rather than writing every album item each scan.
CREATE TABLE gallery_seen (
  page INTEGER PRIMARY KEY,
  ids TEXT NOT NULL CHECK(json_valid(ids))
);
