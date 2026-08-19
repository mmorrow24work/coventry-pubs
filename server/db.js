/**
 * db.js — everything to do with the database lives here.
 *
 * We use SQLite: the whole database is one file on disk (data/pubs.db).
 * No server to install, no connection strings, no Docker. When you later
 * move to Postgres, the SQL you learn here mostly carries over.
 *
 * better-sqlite3 is *synchronous* on purpose. db.prepare(...).all() returns
 * rows immediately rather than a Promise. That is unusual in Node, but for
 * a local SQLite file it is both faster and much easier to read while
 * you're learning. Don't copy that habit to network calls.
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'pubs.db'));

// WAL mode lets reads happen while a write is in progress. Sensible default.
db.pragma('journal_mode = WAL');
// SQLite does not enforce foreign keys unless you ask it to. Always ask.
db.pragma('foreign_keys = ON');

/**
 * The schema.
 *
 * Three tables, and the split between them is the most important design
 * decision in this app:
 *
 *   pubs    — facts about a place. Shared by everyone.
 *   reviews — what the public said. Many reviews per pub.
 *   visits  — YOUR private rating and the date you went. One row per pub.
 *
 * Keeping `visits` separate from `reviews` is what lets you sort by "my
 * rating" and "date I visited" without those ever mixing into the public
 * average. If you had crammed a `my_rating` column onto `pubs`, the app
 * would work today and fall apart the moment a second person used it.
 */
function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pubs (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      name                TEXT    NOT NULL,
      address             TEXT    NOT NULL,
      postcode            TEXT    NOT NULL,
      area                TEXT,
      website             TEXT,
      description         TEXT,
      food                INTEGER NOT NULL DEFAULT 0,
      garden              INTEGER NOT NULL DEFAULT 0,
      free_parking        INTEGER NOT NULL DEFAULT 0,
      dog_friendly        INTEGER NOT NULL DEFAULT 0,
      real_ale            INTEGER NOT NULL DEFAULT 0,
      facilities_verified INTEGER NOT NULL DEFAULT 0,
      lat                 REAL,
      lng                 REAL,
      geocode_source      TEXT,
      UNIQUE(name, postcode)
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      pub_id     INTEGER NOT NULL REFERENCES pubs(id) ON DELETE CASCADE,
      author     TEXT    NOT NULL,
      rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment    TEXT    NOT NULL DEFAULT '',
      created_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS visits (
      pub_id       INTEGER PRIMARY KEY REFERENCES pubs(id) ON DELETE CASCADE,
      rating       INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      notes        TEXT    NOT NULL DEFAULT '',
      date_visited TEXT    NOT NULL,
      updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
    );

    -- Indexes matter once a table gets big. reviews is the one that grows.
    CREATE INDEX IF NOT EXISTS idx_reviews_pub ON reviews(pub_id);
  `);
}

migrate();

module.exports = db;
