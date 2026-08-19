/**
 * app.js — the static version of the app.
 *
 * Same screen as the Node version, but there is no server. The work the
 * Express API used to do — joining reviews to pubs, scoring popularity,
 * filtering and sorting — now happens right here in the browser, against the
 * pub list baked into pubs-data.js and your ratings held in store.js.
 *
 * Worth comparing this file against public/app.js. The rendering is almost
 * identical; what changed is where the data comes from. That's the payoff of
 * having kept the two concerns apart in the first place.
 */

const state = {
  origin: null,
  postcode: '',
  sort: 'popularity',
  search: '',
  filters: { food: false, garden: false, parking: false, ale: false, dogs: false },
  visited: '',
  rows: [],
};

const $ = (sel) => document.querySelector(sel);
const list = $('#list');

/* ------------------------------------------------------------------ *
 * Helpers (same as the server version — see public/app.js for why)
 * ------------------------------------------------------------------ */

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

function formatDistance(km) {
  if (km == null) return '';
  const mi = km * 0.621371;
  if (state.origin && state.origin.source === 'approx-district') {
    return mi < 0.75 ? '~in this area' : `~${Math.round(mi)} mi`;
  }
  return mi < 0.1 ? 'right here' : `${mi.toFixed(1)} mi`;
}

function formatDate(iso) {
  if (!iso) return '';
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-GB',
    { day: 'numeric', month: 'short', year: 'numeric' });
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3000);
}

/* ------------------------------------------------------------------ *
 * Geocoding — identical logic to server/geocode.js, moved client-side
 * ------------------------------------------------------------------ */

const DISTRICT_FALLBACK = {
  CV1: { lat: 52.4081, lng: -1.5106 }, CV2: { lat: 52.4197, lng: -1.4557 },
  CV3: { lat: 52.3922, lng: -1.4788 }, CV4: { lat: 52.3894, lng: -1.5617 },
  CV5: { lat: 52.4083, lng: -1.5486 }, CV6: { lat: 52.4383, lng: -1.5200 },
  CV7: { lat: 52.4700, lng: -1.5100 }, CV8: { lat: 52.3400, lng: -1.5600 },
};

const normalisePostcode = (pc) => {
  const clean = String(pc || '').toUpperCase().replace(/\s+/g, '');
  return clean.length < 5 ? clean : `${clean.slice(0, -3)} ${clean.slice(-3)}`;
};

const districtOf = (pc) => (normalisePostcode(pc).match(/^([A-Z]{1,2}\d{1,2})/) || [])[1];

/**
 * Cache lookups for the session. Without this, every keystroke-triggered
 * re-render would hit postcodes.io again for the same postcode.
 */
const geoCache = new Map();

async function geocode(postcode) {
  const pc = normalisePostcode(postcode);
  if (!pc) return null;
  if (geoCache.has(pc)) return geoCache.get(pc);

  let result = null;
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(pc)}`,
      { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const body = await res.json();
      if (body.result) {
        result = { lat: body.result.latitude, lng: body.result.longitude, source: 'postcodes.io' };
      }
    }
  } catch {
    // offline, blocked, or the service is down — fall through
  }

  if (!result) {
    const guess = DISTRICT_FALLBACK[districtOf(pc)];
    if (guess) result = { ...guess, source: 'approx-district' };
  }

  geoCache.set(pc, result);
  return result;
}

/** Bulk-geocode every pub once, so distances work. Same batching idea. */
let pubCoords = null;

async function locatePubs() {
  if (pubCoords) return pubCoords;
  pubCoords = new Map();

  const postcodes = [...new Set(PUBS.map((p) => normalisePostcode(p.postcode)))];
  try {
    const res = await fetch('https://api.postcodes.io/postcodes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ postcodes }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const body = await res.json();
      for (const row of body.result || []) {
        if (row.result) {
          pubCoords.set(normalisePostcode(row.query), {
            lat: row.result.latitude, lng: row.result.longitude, source: 'postcodes.io',
          });
        }
      }
    }
  } catch {
    // fall through to district estimates below
  }

  for (const pc of postcodes) {
    if (!pubCoords.has(pc)) {
      const guess = DISTRICT_FALLBACK[districtOf(pc)];
      if (guess) pubCoords.set(pc, { ...guess, source: 'approx-district' });
    }
  }
  return pubCoords;
}

function distanceKm(a, b) {
  if (!a || !b) return null;
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/* ------------------------------------------------------------------ *
 * The query — this is what the Express route used to do
 * ------------------------------------------------------------------ */

const CONFIDENCE_THRESHOLD = 3;

function buildRows() {
  const all = store.all();

  // Reviews grouped by pub, so we don't rescan the array 48 times.
  const byPub = new Map();
  for (const r of all.reviews) {
    if (!byPub.has(r.pubKey)) byPub.set(r.pubKey, []);
    byPub.get(r.pubKey).push(r);
  }

  const everyRating = all.reviews.map((r) => r.rating);
  const siteAvg = everyRating.length
    ? everyRating.reduce((a, b) => a + b, 0) / everyRating.length
    : 3.5;

  return PUBS.map((pub) => {
    // Local facility corrections override the shipped data.
    const corrections = store.facilitiesFor(pub.key);
    const merged = { ...pub, ...(corrections || {}) };

    const reviews = byPub.get(pub.key) || [];
    const count = reviews.length;
    const avg = count ? reviews.reduce((s, r) => s + r.rating, 0) / count : null;

    const popularity = count
      ? (count / (count + CONFIDENCE_THRESHOLD)) * avg +
        (CONFIDENCE_THRESHOLD / (count + CONFIDENCE_THRESHOLD)) * siteAvg
      : 0;

    const visit = store.visitFor(pub.key);
    const coords = pubCoords && pubCoords.get(normalisePostcode(pub.postcode));

    return {
      ...merged,
      facilities_verified: merged.facilities_verified || (corrections ? 1 : 0),
      review_count: count,
      avg_rating: avg,
      popularity,
      my_rating: visit ? visit.rating : null,
      date_visited: visit ? visit.date_visited : null,
      distance_km: state.origin && coords ? distanceKm(state.origin, coords) : null,
    };
  });
}

function applyFilters(rows) {
  const flagMap = {
    food: 'food', garden: 'garden', parking: 'free_parking',
    ale: 'real_ale', dogs: 'dog_friendly',
  };

  return rows.filter((p) => {
    for (const [flag, column] of Object.entries(flagMap)) {
      if (state.filters[flag] && !p[column]) return false;
    }
    if (state.visited === 'only' && !p.my_rating) return false;
    if (state.visited === 'not' && p.my_rating) return false;

    if (state.search) {
      const hay = `${p.name} ${p.area} ${p.address}`.toLowerCase();
      if (!hay.includes(state.search.toLowerCase())) return false;
    }
    return true;
  });
}

function applySort(rows) {
  const last = (val, dir) => (val == null ? (dir === 'asc' ? Infinity : -Infinity) : val);

  const sorters = {
    popularity: (a, b) => b.popularity - a.popularity || b.review_count - a.review_count,
    distance: (a, b) => last(a.distance_km, 'asc') - last(b.distance_km, 'asc'),
    visited: (a, b) => String(last(b.date_visited, 'desc'))
      .localeCompare(String(last(a.date_visited, 'desc'))),
    my_rating: (a, b) => last(b.my_rating, 'desc') - last(a.my_rating, 'desc'),
    name: (a, b) => a.name.localeCompare(b.name),
  };

  return [...rows].sort(sorters[state.sort] || sorters.popularity);
}

function refresh() {
  state.rows = applySort(applyFilters(buildRows()));
  render();
  renderSyncBadge();
}

/* ------------------------------------------------------------------ *
 * Render
 * ------------------------------------------------------------------ */

function facilityBadges(p) {
  const items = [
    [p.food, '🍽️ Food'], [p.garden, '🌳 Garden'], [p.free_parking, '🅿️ Free parking'],
    [p.real_ale, '🛢️ Real ale'], [p.dog_friendly, '🐕 Dogs'],
  ];
  const on = items.filter(([yes]) => yes).map(([, label]) => label);
  if (!on.length) return '<span class="badge">No facilities listed</span>';
  const cls = `badge on${p.facilities_verified ? '' : ' unverified'}`;
  return on.map((label) => `<span class="${cls}">${label}</span>`).join('');
}

function pubCard(p) {
  const score = p.review_count
    ? `<div class="stars">${stars(p.avg_rating)}</div>
       <div class="num">${p.avg_rating.toFixed(1)}</div>
       <span class="count">${p.review_count} review${p.review_count === 1 ? '' : 's'}</span>`
    : '<span class="none">No reviews yet</span>';

  const distance = p.distance_km != null
    ? `<span class="distance">${formatDistance(p.distance_km)}</span>` : '<span></span>';

  const mine = p.my_rating
    ? `<span class="mine">Mine: ${stars(p.my_rating)}<small>${formatDate(p.date_visited)}</small></span>`
    : '<span></span>';

  return `
    <article class="pub" data-key="${esc(p.key)}" tabindex="0" role="button"
             aria-label="${esc(p.name)}, ${esc(p.area || '')}">
      <div class="pub-top">
        <div>
          <h2>${esc(p.name)}</h2>
          <p class="where">${esc(p.area || '')}${p.area ? ' · ' : ''}${esc(p.postcode)}</p>
        </div>
        <div class="score">${score}</div>
      </div>
      <p class="blurb">${esc(p.description || '')}</p>
      <div class="badges">${facilityBadges(p)}</div>
      <div class="pub-foot">${distance}${mine}</div>
    </article>`;
}

function render() {
  list.innerHTML = state.rows.map(pubCard).join('');
  $('#empty').hidden = state.rows.length > 0;

  const n = state.rows.length;
  $('#result-count').textContent =
    `${n} pub${n === 1 ? '' : 's'}${state.origin ? ` · sorted from ${state.postcode.toUpperCase()}` : ''}`;

  const s = store.stats();
  $('#tagline').textContent =
    `${PUBS.length} pubs · ${s.reviews} review${s.reviews === 1 ? '' : 's'} · ${s.visits} you've been to`;

  const note = $('#origin-note');
  if (state.origin && state.origin.source === 'approx-district') {
    note.innerHTML = '<span class="warn">Heads up:</span> couldn\'t reach the postcode service, so distances are estimated from the postcode district and may be off by up to a mile.';
    note.hidden = false;
  } else if (state.origin) {
    note.textContent = `Measuring from ${state.postcode.toUpperCase()}. Distances are straight-line, not walking routes.`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

/* ------------------------------------------------------------------ *
 * Detail dialog
 * ------------------------------------------------------------------ */

const dialog = $('#detail');

function openPub(key) {
  const pub = state.rows.find((p) => p.key === key)
    || buildRows().find((p) => p.key === key);
  if (!pub) return;

  const reviews = store.reviewsFor(key);
  const visit = store.visitFor(key);
  const today = new Date().toISOString().slice(0, 10);

  const shareText = `${pub.name}, ${pub.area || 'Coventry'} (${pub.postcode})` +
    (visit ? ` — my rating ${visit.rating}/5` : '') +
    (pub.avg_rating ? ` — rated ${pub.avg_rating.toFixed(1)}/5` : '') +
    ' · found on Coventry Pubs';

  const shareUrl = `${location.origin}${location.pathname}?pub=${encodeURIComponent(key)}`;
  const waHref = `https://wa.me/?text=${encodeURIComponent(shareText + ' ' + shareUrl)}`;
  const fbHref = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}&quote=${encodeURIComponent(shareText)}`;
  const mapsHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(pub.name + ', ' + pub.postcode)}`;

  const reviewsHtml = reviews.length
    ? reviews.map((r) => `
        <div class="review">
          <div class="review-head">
            <strong>${esc(r.author)}</strong>
            <span class="when">${new Date(r.created_at).toLocaleDateString('en-GB')}
              <button type="button" class="link-del" data-del="${esc(r.id)}" aria-label="Delete review">×</button>
            </span>
          </div>
          <div class="stars">${stars(r.rating)}</div>
          ${r.comment ? `<p>${esc(r.comment)}</p>` : ''}
        </div>`).join('')
    : '<p class="where">No reviews yet. Add the first.</p>';

  $('#detail-body').innerHTML = `
    <h2>${esc(pub.name)}</h2>
    <p class="where">${esc(pub.address)} · ${esc(pub.postcode)}${pub.area ? ' · ' + esc(pub.area) : ''}</p>
    ${pub.description ? `<p>${esc(pub.description)}</p>` : ''}

    <h3>Facilities</h3>
    <div class="facility-toggles">
      ${[['food', '🍽️ Food'], ['garden', '🌳 Garden'], ['free_parking', '🅿️ Free parking'],
         ['real_ale', '🛢️ Real ale'], ['dog_friendly', '🐕 Dogs']]
        .map(([k, label]) => `
          <label class="chip">
            <input type="checkbox" data-facility="${k}" ${pub[k] ? 'checked' : ''}>
            <span>${label}</span>
          </label>`).join('')}
    </div>
    ${pub.facilities_verified ? '' : '<p class="hint">These facilities are unconfirmed — tick or untick to correct them.</p>'}

    <h3>Links &amp; sharing</h3>
    <div class="links">
      ${pub.website ? `<a class="link-btn" href="${esc(pub.website)}" target="_blank" rel="noopener">🌐 Website &amp; events</a>` : ''}
      <a class="link-btn" href="${mapsHref}" target="_blank" rel="noopener">📍 Map &amp; photos</a>
      <a class="link-btn wa" href="${waHref}" target="_blank" rel="noopener">💬 WhatsApp</a>
      <a class="link-btn fb" href="${fbHref}" target="_blank" rel="noopener">📘 Facebook</a>
      <button type="button" class="link-btn" id="copy-link">🔗 Copy link</button>
    </div>

    <h3>My visit</h3>
    <form id="visit-form" class="form-grid">
      <div>
        <label for="visit-rating">My rating</label>
        <select id="visit-rating">
          ${[5, 4, 3, 2, 1].map((n) =>
            `<option value="${n}" ${visit && visit.rating === n ? 'selected' : ''}>${stars(n)} ${n}</option>`).join('')}
        </select>
      </div>
      <div>
        <label for="visit-date">Date visited</label>
        <input type="date" id="visit-date" value="${visit ? visit.date_visited : today}" max="${today}">
      </div>
      <div class="full">
        <label for="visit-notes">Private notes</label>
        <textarea id="visit-notes" placeholder="Who you were with, what you drank, whether you'd go back…">${esc(visit ? visit.notes : '')}</textarea>
      </div>
      <div class="full form-actions">
        <button type="submit" class="btn btn-primary">${visit ? 'Update my visit' : 'Mark as visited'}</button>
        ${visit ? '<button type="button" class="btn btn-quiet" id="visit-delete">Remove</button>' : ''}
      </div>
    </form>

    <h3>Reviews${reviews.length ? ` (${reviews.length})` : ''}</h3>
    ${reviewsHtml}

    <h3>Add a review</h3>
    <form id="review-form" class="form-grid">
      <div>
        <label for="review-author">Name</label>
        <input type="text" id="review-author" maxlength="60" required>
      </div>
      <div>
        <label for="review-rating">Rating</label>
        <select id="review-rating">
          ${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${stars(n)} ${n}</option>`).join('')}
        </select>
      </div>
      <div class="full">
        <label for="review-comment">Comment</label>
        <textarea id="review-comment" maxlength="1000" placeholder="What's it like?"></textarea>
      </div>
      <div class="full form-actions">
        <button type="submit" class="btn btn-primary">Post review</button>
      </div>
      <p class="err full" id="review-error" hidden></p>
    </form>
  `;

  wireDetail(pub, shareUrl);
  if (!dialog.open) dialog.showModal();
}

function wireDetail(pub, shareUrl) {
  const body = $('#detail-body');

  body.querySelectorAll('[data-facility]').forEach((box) => {
    box.addEventListener('change', () => {
      const flags = {};
      body.querySelectorAll('[data-facility]').forEach((b) => {
        flags[b.dataset.facility] = b.checked ? 1 : 0;
      });
      store.saveFacilities(pub.key, flags);
      toast('Facilities updated');
      refresh();
    });
  });

  body.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.deleteReview(btn.dataset.del);
      toast('Review deleted');
      refresh();
      openPub(pub.key);
    });
  });

  $('#copy-link').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(shareUrl); toast('Link copied'); }
    catch { toast(shareUrl); }
  });

  $('#visit-form').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      store.saveVisit(pub.key, {
        rating: $('#visit-rating').value,
        date_visited: $('#visit-date').value,
        notes: $('#visit-notes').value,
      });
      toast('Visit saved');
      refresh();
      openPub(pub.key);
    } catch (err) { toast(err.message); }
  });

  const del = $('#visit-delete');
  if (del) {
    del.addEventListener('click', () => {
      store.deleteVisit(pub.key);
      toast('Visit removed');
      refresh();
      openPub(pub.key);
    });
  }

  $('#review-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const err = $('#review-error');
    err.hidden = true;
    try {
      store.addReview(pub.key, {
        author: $('#review-author').value,
        rating: $('#review-rating').value,
        comment: $('#review-comment').value,
      });
      toast('Review added');
      refresh();
      openPub(pub.key);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
    }
  });
}

/* ------------------------------------------------------------------ *
 * Sync dialog
 * ------------------------------------------------------------------ */

const syncDialog = $('#sync');

function renderSyncBadge() {
  const s = store.stats();
  const dot = $('#sync-dot');
  const label = $('#sync-label');

  if (!gistSync.configured) {
    dot.className = 'sync-dot off';
    label.textContent = 'Sync';
  } else if (s.dirty) {
    dot.className = 'sync-dot dirty';
    label.textContent = 'Unsaved';
  } else {
    dot.className = 'sync-dot ok';
    label.textContent = 'Synced';
  }
}

function renderSyncStatus() {
  const s = store.stats();
  const el = $('#sync-status');

  const lines = [
    `<strong>${s.reviews}</strong> review${s.reviews === 1 ? '' : 's'} and <strong>${s.visits}</strong> visit${s.visits === 1 ? '' : 's'} in this browser`,
  ];
  if (!gistSync.configured) {
    lines.push('Not connected to a Gist yet.');
  } else if (s.dirty) {
    lines.push('<span class="warn">You have changes that aren\'t in the Gist yet.</span>');
  } else if (s.syncedAt) {
    lines.push(`Last synced ${new Date(s.syncedAt).toLocaleString('en-GB')}.`);
  }
  el.innerHTML = lines.map((l) => `<p>${l}</p>`).join('');

  $('#token-input').value = gistSync.token ? '••••••••••••••••' : '';
  $('#gist-input').value = gistSync.id;

  const open = $('#gist-open');
  open.hidden = !gistSync.id;
  if (gistSync.id) open.href = `https://gist.github.com/${gistSync.id}`;
}

function syncError(err) {
  const el = $('#sync-error');
  if (!err) { el.hidden = true; return; }
  el.textContent = err.message || String(err);
  el.hidden = false;
}

async function withBusy(button, fn) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Working…';
  syncError(null);
  try {
    await fn();
  } catch (err) {
    console.error(err);
    syncError(err);
  } finally {
    button.disabled = false;
    button.textContent = original;
    renderSyncStatus();
    renderSyncBadge();
  }
}

$('#open-sync').addEventListener('click', () => {
  renderSyncStatus();
  syncError(null);
  syncDialog.showModal();
});
$('#sync-close').addEventListener('click', () => syncDialog.close());
syncDialog.addEventListener('click', (e) => { if (e.target === syncDialog) syncDialog.close(); });

$('#token-save').addEventListener('click', (e) => withBusy(e.target, async () => {
  const value = $('#token-input').value.trim();
  if (!value || value.startsWith('•')) throw new Error('Paste a token first');
  gistSync.token = value;
  const who = await gistSync.whoami();
  $('#token-who').textContent = `Connected as ${who}.`;
  toast(`Token saved — connected as ${who}`);
}));

$('#gist-save').addEventListener('click', (e) => withBusy(e.target, async () => {
  const value = $('#gist-input').value.trim();
  if (!value) throw new Error('Paste a Gist ID first');
  // Accept a full gist URL as well as a bare id — people will paste either.
  gistSync.id = value.replace(/^https?:\/\/gist\.github\.com\/[^/]+\//, '').replace(/[#?].*$/, '');
  await gistSync.fetchRemote();
  toast('Gist connected');
}));

$('#gist-create').addEventListener('click', (e) => withBusy(e.target, async () => {
  if (!gistSync.token) throw new Error('Save a token first');
  const id = await gistSync.create();
  toast('Gist created');
  $('#gist-input').value = id;
}));

$('#sync-push').addEventListener('click', (e) => withBusy(e.target, async () => {
  if (!gistSync.configured) throw new Error('Connect a token and a Gist first');
  try {
    await gistSync.push();
    toast('Saved to Gist');
  } catch (err) {
    if (err.code !== 'CONFLICT') throw err;
    const ok = confirm(
      'The Gist has newer changes from another browser.\n\n' +
      'OK  = overwrite them with what is in this browser\n' +
      'Cancel = stop (use Merge instead to keep both)'
    );
    if (!ok) throw new Error('Push cancelled — try Merge, then Save again.');
    await gistSync.push({ force: true });
    toast('Saved to Gist (overwrote remote)');
  }
}));

$('#sync-merge').addEventListener('click', (e) => withBusy(e.target, async () => {
  if (!gistSync.configured) throw new Error('Connect a token and a Gist first');
  await gistSync.merge();
  await gistSync.push({ force: true });
  toast('Merged and saved');
  refresh();
}));

$('#sync-pull').addEventListener('click', (e) => withBusy(e.target, async () => {
  if (!gistSync.configured) throw new Error('Connect a token and a Gist first');
  if (!confirm('Replace everything in this browser with the Gist copy?')) return;
  await gistSync.pull();
  toast('Loaded from Gist');
  refresh();
}));

$('#wipe').addEventListener('click', () => {
  if (!confirm('Erase all reviews and visits stored in this browser? The Gist copy is untouched.')) return;
  store.clear();
  toast('Local data erased');
  refresh();
  renderSyncStatus();
});

$('#forget-token').addEventListener('click', () => {
  gistSync.token = '';
  $('#token-who').textContent = '';
  toast('Token removed from this browser');
  renderSyncStatus();
  renderSyncBadge();
});

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

function debounce(fn, ms = 200) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

$('#search').addEventListener('input', debounce((e) => {
  state.search = e.target.value.trim();
  refresh();
}));

$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; refresh(); });

async function applyPostcode() {
  state.postcode = $('#postcode').value.trim();
  if (!state.postcode) { state.origin = null; refresh(); return; }

  await locatePubs();
  state.origin = await geocode(state.postcode);
  if (!state.origin) { toast('That postcode is not one I recognise'); return; }

  if (state.sort !== 'distance') {
    state.sort = 'distance';
    $('#sort').value = 'distance';
  }
  refresh();
}

$('#postcode-go').addEventListener('click', applyPostcode);
$('#postcode').addEventListener('keydown', (e) => { if (e.key === 'Enter') applyPostcode(); });

document.querySelectorAll('[data-filter]').forEach((box) => {
  box.addEventListener('change', () => {
    state.filters[box.dataset.filter] = box.checked;
    refresh();
  });
});

document.querySelectorAll('input[name="visited"]').forEach((radio) => {
  radio.addEventListener('change', () => { state.visited = radio.value; refresh(); });
});

$('#clear').addEventListener('click', () => {
  Object.keys(state.filters).forEach((k) => { state.filters[k] = false; });
  state.visited = ''; state.search = ''; state.postcode = '';
  state.origin = null; state.sort = 'popularity';

  document.querySelectorAll('[data-filter]').forEach((b) => { b.checked = false; });
  $('#search').value = ''; $('#postcode').value = ''; $('#sort').value = 'popularity';
  document.querySelector('input[name="visited"][value=""]').checked = true;
  refresh();
});

list.addEventListener('click', (e) => {
  const card = e.target.closest('.pub');
  if (card) openPub(card.dataset.key);
});
list.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    const card = e.target.closest('.pub');
    if (card) { e.preventDefault(); openPub(card.dataset.key); }
  }
});

$('#detail-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

/* ------------------------------------------------------------------ *
 * Start
 * ------------------------------------------------------------------ */

(function init() {
  refresh();

  const wanted = new URLSearchParams(location.search).get('pub');
  if (wanted) openPub(wanted);

  // Locate the pubs in the background so distances are ready the moment
  // someone types a postcode. Nothing on screen waits for it.
  locatePubs().then(() => { if (state.origin) refresh(); });
})();
