/**
 * geocode.js — turning a postcode like "CV1 3BA" into coordinates.
 *
 * We use postcodes.io, a free UK postcode API with no key and no rate limit
 * worth worrying about. Two things here are worth copying into other projects:
 *
 *  1. CACHING. We geocode each pub once and store lat/lng in the database.
 *     Calling an external API on every page load would be slow, rude, and
 *     would break your app the moment that API has a bad day.
 *
 *  2. GRACEFUL DEGRADATION. If the API is unreachable we fall back to an
 *     approximate centre point for the postcode district (the "CV1" part).
 *     The app still works, distances are just rougher, and we record which
 *     source we used in `geocode_source` so we can tell the difference and
 *     be honest about it in the UI.
 *
 * Rule of thumb: any time your app depends on someone else's server, ask
 * "what does the user see when this is down?" A blank screen is the wrong
 * answer.
 */

const db = require('./db');

const POSTCODES_API = 'https://api.postcodes.io/postcodes';

/**
 * Approximate centre of each Coventry postcode district.
 * Only used when the real API can't be reached. Good to roughly a mile.
 */
const DISTRICT_FALLBACK = {
  CV1: { lat: 52.4081, lng: -1.5106 }, // city centre
  CV2: { lat: 52.4197, lng: -1.4557 }, // Stoke, Wyken, Walsgrave, Aldermans Green
  CV3: { lat: 52.3922, lng: -1.4788 }, // Cheylesmore, Binley, Willenhall
  CV4: { lat: 52.3894, lng: -1.5617 }, // Canley, Tile Hill, Westwood
  CV5: { lat: 52.4083, lng: -1.5486 }, // Earlsdon, Chapelfields, Allesley
  CV6: { lat: 52.4383, lng: -1.5200 }, // Radford, Holbrooks, Longford, Coundon
  CV7: { lat: 52.4700, lng: -1.5100 }, // Ash Green, Keresley outskirts
  CV8: { lat: 52.3400, lng: -1.5600 }, // Kenilworth side
};

/** "cv1 3ba" -> "CV1 3BA"; "CV13BA" -> "CV1 3BA" */
function normalise(postcode) {
  const clean = String(postcode || '').toUpperCase().replace(/\s+/g, '');
  if (clean.length < 5) return clean;
  return `${clean.slice(0, -3)} ${clean.slice(-3)}`;
}

/** "CV1 3BA" -> "CV1" */
function district(postcode) {
  const m = normalise(postcode).match(/^([A-Z]{1,2}\d{1,2})/);
  return m ? m[1] : null;
}

function fallbackFor(postcode) {
  const hit = DISTRICT_FALLBACK[district(postcode)];
  return hit ? { ...hit, source: 'approx-district' } : null;
}

/**
 * Look up a single postcode. Returns { lat, lng, source } or null.
 * `source` is 'postcodes.io' when exact, 'approx-district' when estimated.
 */
async function lookup(postcode) {
  const pc = normalise(postcode);
  if (!pc) return null;

  try {
    const res = await fetch(`${POSTCODES_API}/${encodeURIComponent(pc)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const body = await res.json();
      if (body.result) {
        return {
          lat: body.result.latitude,
          lng: body.result.longitude,
          source: 'postcodes.io',
        };
      }
    }
  } catch {
    // Network down, DNS blocked, timeout — fall through to the estimate.
  }

  return fallbackFor(pc);
}

/**
 * Geocode every pub that doesn't have coordinates yet.
 *
 * postcodes.io has a bulk endpoint that takes up to 100 postcodes in one
 * POST. One request for 48 pubs instead of 48 requests is the difference
 * between "instant" and "please wait". Batching is nearly always available
 * if you read the API docs, and nearly always worth using.
 */
async function backfillPubCoordinates({ verbose = true } = {}) {
  // Pick up pubs with no coordinates at all, AND ones we previously had to
  // estimate — so a later boot with working network quietly upgrades them.
  const pending = db
    .prepare(`
      SELECT id, postcode FROM pubs
      WHERE lat IS NULL OR lng IS NULL OR geocode_source = 'approx-district'
    `)
    .all();

  if (pending.length === 0) return { updated: 0, exact: 0, approx: 0 };

  const save = db.prepare(
    'UPDATE pubs SET lat = ?, lng = ?, geocode_source = ? WHERE id = ?'
  );

  let results = null;
  try {
    const res = await fetch(POSTCODES_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postcodes: pending.map((p) => normalise(p.postcode)) }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const body = await res.json();
      results = new Map(
        (body.result || []).map((r) => [normalise(r.query), r.result])
      );
    }
  } catch {
    if (verbose) {
      console.log('  postcodes.io unreachable — using approximate district centres');
    }
  }

  let exact = 0;
  let approx = 0;

  // A transaction makes 48 UPDATEs one disk write instead of 48. On SQLite
  // this is not a micro-optimisation, it is roughly a 100x difference.
  const writeAll = db.transaction((rows) => {
    for (const pub of rows) {
      const hit = results && results.get(normalise(pub.postcode));
      if (hit) {
        save.run(hit.latitude, hit.longitude, 'postcodes.io', pub.id);
        exact++;
      } else {
        const guess = fallbackFor(pub.postcode);
        if (guess) {
          save.run(guess.lat, guess.lng, guess.source, pub.id);
          approx++;
        }
      }
    }
  });
  writeAll(pending);

  if (verbose) {
    console.log(`  geocoded ${exact + approx} pubs (${exact} exact, ${approx} approximate)`);
  }
  return { updated: exact + approx, exact, approx };
}

/**
 * The haversine formula: distance between two points on a sphere, in km.
 *
 * You could subtract the latitudes and longitudes and use Pythagoras, and
 * over a city the size of Coventry the error would be small. Haversine is
 * only a few lines more and is correct everywhere, so just use haversine.
 */
function distanceKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const R = 6371; // Earth's mean radius in km
  const toRad = (deg) => (deg * Math.PI) / 180;

  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * R * Math.asin(Math.sqrt(h));
}

module.exports = {
  lookup,
  backfillPubCoordinates,
  distanceKm,
  normalise,
  district,
};
