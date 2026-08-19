/**
 * index.js — the web server.
 *
 * Express does two jobs here:
 *   1. Serves the static frontend from /public
 *   2. Exposes a small JSON API under /api that the frontend calls
 *
 * That separation is the whole point of the architecture. The frontend never
 * touches the database; it asks the API. The API never renders HTML; it
 * returns data. If you later replace the frontend with a React app or a
 * phone app, the API doesn't change at all.
 */

const express = require('express');
const path = require('path');
const db = require('./db');
const { lookup, backfillPubCoordinates, distanceKm } = require('./geocode');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

/* ------------------------------------------------------------------ *
 * Popularity
 * ------------------------------------------------------------------ */

/**
 * Sorting by raw average rating is a trap. A pub with a single 5-star review
 * from the landlord's mate would beat a pub with forty reviews averaging 4.6.
 *
 * The fix is a Bayesian average: start every pub off holding a few imaginary
 * reviews at the site-wide average, and let real reviews gradually outvote
 * them. A pub needs genuine volume before it can reach the top.
 *
 *   score = (v / (v + m)) * R  +  (m / (v + m)) * C
 *
 *   v = this pub's number of reviews
 *   R = this pub's average rating
 *   m = how many reviews before we start trusting it (we use 3)
 *   C = the average rating across every pub on the site
 *
 * This is the same idea IMDb uses for its Top 250. Worth understanding — the
 * "obvious" version of a ranking is wrong surprisingly often.
 */
const CONFIDENCE_THRESHOLD = 3;

function siteWideAverage() {
  const row = db.prepare('SELECT AVG(rating) AS avg FROM reviews').get();
  return row.avg ?? 3.5; // sensible starting point on an empty database
}

function popularityScore(avgRating, reviewCount, siteAvg) {
  if (!reviewCount) return 0;
  const v = reviewCount;
  const m = CONFIDENCE_THRESHOLD;
  return (v / (v + m)) * avgRating + (m / (v + m)) * siteAvg;
}

/* ------------------------------------------------------------------ *
 * GET /api/pubs
 * ------------------------------------------------------------------ */

/**
 * The one endpoint that does most of the work. Supports:
 *   ?postcode=CV1+3BA   add a distance_km to every pub
 *   ?sort=popularity|distance|visited|my_rating|name
 *   ?food=1 &garden=1 &parking=1 &ale=1 &dogs=1   filters
 *   ?visited=only|not
 *   ?q=text             search name / area / address
 *
 * Note that filtering happens in SQL but distance sorting happens in JS.
 * That's deliberate: SQLite has no built-in geo functions, and with 48 rows
 * doing the maths in JavaScript is instant. At 50,000 rows you'd reach for
 * PostGIS or a bounding-box pre-filter instead.
 */
app.get('/api/pubs', async (req, res) => {
  try {
    const { postcode, sort = 'popularity', q, visited } = req.query;

    const where = [];
    const params = [];

    // Each of these maps a query string flag onto a SQL condition.
    const flagColumns = {
      food: 'p.food',
      garden: 'p.garden',
      parking: 'p.free_parking',
      ale: 'p.real_ale',
      dogs: 'p.dog_friendly',
    };
    for (const [flag, column] of Object.entries(flagColumns)) {
      if (req.query[flag] === '1') where.push(`${column} = 1`);
    }

    if (q) {
      where.push('(p.name LIKE ? OR p.area LIKE ? OR p.address LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like);
    }

    if (visited === 'only') where.push('v.pub_id IS NOT NULL');
    if (visited === 'not') where.push('v.pub_id IS NULL');

    // LEFT JOIN, not JOIN: we want every pub, including ones with no reviews
    // and ones you haven't visited. An inner join here would silently drop
    // most of the list — a classic and very easy mistake to make.
    const sql = `
      SELECT
        p.*,
        COUNT(r.id)            AS review_count,
        ROUND(AVG(r.rating), 2) AS avg_rating,
        v.rating               AS my_rating,
        v.notes                AS my_notes,
        v.date_visited         AS date_visited
      FROM pubs p
      LEFT JOIN reviews r ON r.pub_id = p.id
      LEFT JOIN visits  v ON v.pub_id = p.id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      GROUP BY p.id
    `;

    let pubs = db.prepare(sql).all(...params);

    const siteAvg = siteWideAverage();
    pubs = pubs.map((p) => ({
      ...p,
      avg_rating: p.avg_rating ?? null,
      popularity: Number(
        popularityScore(p.avg_rating ?? 0, p.review_count, siteAvg).toFixed(3)
      ),
    }));

    // Distance, only if the user gave us a postcode to measure from.
    let origin = null;
    if (postcode) {
      origin = await lookup(postcode);
      if (origin) {
        pubs = pubs.map((p) => ({
          ...p,
          distance_km: distanceKm(origin, { lat: p.lat, lng: p.lng }),
        }));
      }
    }

    // Sorting. `nullsLast` keeps pubs with no data from squatting at the top
    // of a descending sort, which looks broken to a user.
    const nullsLast = (val, dir) =>
      val == null ? (dir === 'asc' ? Infinity : -Infinity) : val;

    const sorters = {
      popularity: (a, b) => b.popularity - a.popularity || b.review_count - a.review_count,
      distance: (a, b) =>
        nullsLast(a.distance_km, 'asc') - nullsLast(b.distance_km, 'asc'),
      visited: (a, b) =>
        String(nullsLast(b.date_visited, 'desc')).localeCompare(
          String(nullsLast(a.date_visited, 'desc'))
        ),
      my_rating: (a, b) =>
        nullsLast(b.my_rating, 'desc') - nullsLast(a.my_rating, 'desc'),
      name: (a, b) => a.name.localeCompare(b.name),
    };

    pubs.sort(sorters[sort] || sorters.popularity);

    res.json({
      origin: origin ? { ...origin, postcode } : null,
      count: pubs.length,
      pubs,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to load pubs' });
  }
});

/* ------------------------------------------------------------------ *
 * GET /api/pubs/:id — one pub, with its full review list
 * ------------------------------------------------------------------ */

app.get('/api/pubs/:id', (req, res) => {
  const pub = db.prepare('SELECT * FROM pubs WHERE id = ?').get(req.params.id);
  if (!pub) return res.status(404).json({ error: 'No such pub' });

  pub.reviews = db
    .prepare('SELECT * FROM reviews WHERE pub_id = ? ORDER BY created_at DESC')
    .all(pub.id);
  pub.visit = db.prepare('SELECT * FROM visits WHERE pub_id = ?').get(pub.id) || null;

  res.json(pub);
});

/* ------------------------------------------------------------------ *
 * POST /api/pubs/:id/reviews — a public review
 * ------------------------------------------------------------------ */

app.post('/api/pubs/:id/reviews', (req, res) => {
  const { author, rating, comment } = req.body || {};

  // Validate on the SERVER, always. Client-side validation is a convenience
  // for honest users; it stops nobody. Anyone can post straight to this URL.
  const numericRating = Number(rating);
  if (!author || !String(author).trim()) {
    return res.status(400).json({ error: 'Please give a name' });
  }
  if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
    return res.status(400).json({ error: 'Rating must be a whole number from 1 to 5' });
  }

  const pub = db.prepare('SELECT id FROM pubs WHERE id = ?').get(req.params.id);
  if (!pub) return res.status(404).json({ error: 'No such pub' });

  const info = db
    .prepare('INSERT INTO reviews (pub_id, author, rating, comment) VALUES (?, ?, ?, ?)')
    .run(pub.id, String(author).trim().slice(0, 60), numericRating, String(comment || '').slice(0, 1000));

  res.status(201).json(
    db.prepare('SELECT * FROM reviews WHERE id = ?').get(info.lastInsertRowid)
  );
});

/* ------------------------------------------------------------------ *
 * PUT / DELETE /api/pubs/:id/visit — your own private rating
 * ------------------------------------------------------------------ */

app.put('/api/pubs/:id/visit', (req, res) => {
  const { rating, notes, date_visited } = req.body || {};

  const numericRating = Number(rating);
  if (!Number.isInteger(numericRating) || numericRating < 1 || numericRating > 5) {
    return res.status(400).json({ error: 'Rating must be a whole number from 1 to 5' });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date_visited || ''))) {
    return res.status(400).json({ error: 'Date visited must look like 2026-08-19' });
  }

  const pub = db.prepare('SELECT id FROM pubs WHERE id = ?').get(req.params.id);
  if (!pub) return res.status(404).json({ error: 'No such pub' });

  // UPSERT: insert, or update the existing row if there already is one.
  // Saves you doing a SELECT then branching, and avoids a race condition.
  db.prepare(`
    INSERT INTO visits (pub_id, rating, notes, date_visited, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(pub_id) DO UPDATE SET
      rating       = excluded.rating,
      notes        = excluded.notes,
      date_visited = excluded.date_visited,
      updated_at   = datetime('now')
  `).run(pub.id, numericRating, String(notes || '').slice(0, 1000), date_visited);

  res.json(db.prepare('SELECT * FROM visits WHERE pub_id = ?').get(pub.id));
});

app.delete('/api/pubs/:id/visit', (req, res) => {
  db.prepare('DELETE FROM visits WHERE pub_id = ?').run(req.params.id);
  res.status(204).end();
});

/* ------------------------------------------------------------------ *
 * PATCH /api/pubs/:id/facilities — crowd-corrected facility flags
 * ------------------------------------------------------------------ */

app.patch('/api/pubs/:id/facilities', (req, res) => {
  const allowed = ['food', 'garden', 'free_parking', 'dog_friendly', 'real_ale'];
  const updates = [];
  const values = [];

  for (const key of allowed) {
    if (key in (req.body || {})) {
      updates.push(`${key} = ?`);
      values.push(req.body[key] ? 1 : 0);
    }
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });

  // Anyone correcting the data counts as verifying it.
  updates.push('facilities_verified = 1');
  values.push(req.params.id);

  const info = db
    .prepare(`UPDATE pubs SET ${updates.join(', ')} WHERE id = ?`)
    .run(...values);

  if (!info.changes) return res.status(404).json({ error: 'No such pub' });
  res.json(db.prepare('SELECT * FROM pubs WHERE id = ?').get(req.params.id));
});

/* ------------------------------------------------------------------ *
 * GET /api/stats — small summary for the header
 * ------------------------------------------------------------------ */

app.get('/api/stats', (req, res) => {
  res.json({
    pubs: db.prepare('SELECT COUNT(*) AS n FROM pubs').get().n,
    reviews: db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,
    visited: db.prepare('SELECT COUNT(*) AS n FROM visits').get().n,
    approx_located: db
      .prepare("SELECT COUNT(*) AS n FROM pubs WHERE geocode_source = 'approx-district'")
      .get().n,
  });
});

/* ------------------------------------------------------------------ */

if (require.main === module) {
  (async () => {
    // Try to sharpen any approximate coordinates on every boot. If the API
    // is reachable now but wasn't last time, this quietly upgrades the data.
    await backfillPubCoordinates({ verbose: true });
    app.listen(PORT, () => {
      console.log(`\n  Coventry Pubs running at http://localhost:${PORT}\n`);
    });
  })();
}

module.exports = app;
