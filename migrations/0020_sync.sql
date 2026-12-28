CREATE TABLE gallery_sync (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  owner TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE gallery_stage (
  owner TEXT NOT NULL, file_id TEXT NOT NULL, payload TEXT,
  PRIMARY KEY(owner,file_id)
);
