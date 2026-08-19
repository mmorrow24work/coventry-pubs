/**
 * app.js — the entire frontend. No framework, no build step.
 *
 * The shape to notice, because every framework you learn later is a fancier
 * version of it:
 *
 *     state  ->  render()  ->  DOM
 *       ^                        |
 *       +------ events ----------+
 *
 * There is ONE object called `state`. Nothing else remembers anything. Every
 * event handler changes `state` and then calls render(). render() draws the
 * screen from `state` and never reads the DOM to find out what's going on.
 *
 * That discipline is what React, Vue and Svelte are selling. Doing it by hand
 * once means you'll understand what they're actually doing for you.
 */

const state = {
  pubs: [],
  origin: null,        // { lat, lng, source, postcode } once a postcode is set
  postcode: '',
  sort: 'popularity',
  search: '',
  filters: { food: false, garden: false, parking: false, ale: false, dogs: false },
  visited: '',         // '' | 'only' | 'not'
  loading: true,
};

const $ = (sel) => document.querySelector(sel);
const list = $('#list');

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

/**
 * Escape anything that came from a user before putting it in HTML.
 *
 * This is not optional. Without it, someone posts a review containing a
 * <script> tag and it runs in every visitor's browser — that's a cross-site
 * scripting (XSS) hole, one of the most common real vulnerabilities on the
 * web. Any time you build HTML from a string, ask where the string came from.
 */
function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

function miles(km) {
  if (km == null) return null;
  return km * 0.621371;
}

/**
 * Show distance at a precision the data actually justifies.
 *
 * When we only have an approximate district centre, every pub in that
 * district sits on the same point, so "0.0 mi" would be a confident lie.
 * Round hard and prefix with ~ so the number reads as the estimate it is.
 * Matching your output precision to your input precision is a small habit
 * that saves you from a lot of embarrassing bug reports.
 */
function formatDistance(km) {
  const mi = miles(km);
  if (mi == null) return '';

  const approx = state.origin && state.origin.source === 'approx-district';
  if (approx) return mi < 0.75 ? '~in this area' : `~${Math.round(mi)} mi`;

  return mi < 0.1 ? 'right here' : `${mi.toFixed(1)} mi`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ------------------------------------------------------------------ *
 * Talking to the API
 * ------------------------------------------------------------------ */

/**
 * Build the query string from state and fetch. Because the URL is derived
 * entirely from `state`, the server response is always consistent with what
 * the controls show — there's no way for them to drift apart.
 */
async function load() {
  const params = new URLSearchParams({ sort: state.sort });
  if (state.postcode) params.set('postcode', state.postcode);
  if (state.search) params.set('q', state.search);
  if (state.visited) params.set('visited', state.visited);
  for (const [key, on] of Object.entries(state.filters)) {
    if (on) params.set(key, '1');
  }

  state.loading = true;
  try {
    const res = await fetch(`/api/pubs?${params}`);
    if (!res.ok) throw new Error(`Server said ${res.status}`);
    const data = await res.json();
    state.pubs = data.pubs;
    state.origin = data.origin;
  } catch (err) {
    console.error(err);
    toast('Could not reach the server');
    state.pubs = [];
  } finally {
    state.loading = false;
    render();
  }
}

async function loadStats() {
  try {
    const s = await (await fetch('/api/stats')).json();
    $('#tagline').textContent =
      `${s.pubs} pubs · ${s.reviews} public reviews · ${s.visited} you've been to`;
  } catch {
    $('#tagline').textContent = 'Pubs, ratings and a way to remember which ones you liked.';
  }
}

/* ------------------------------------------------------------------ *
 * Render
 * ------------------------------------------------------------------ */

function facilityBadges(p) {
  const items = [
    [p.food, '🍽️ Food'],
    [p.garden, '🌳 Garden'],
    [p.free_parking, '🅿️ Free parking'],
    [p.real_ale, '🛢️ Real ale'],
    [p.dog_friendly, '🐕 Dogs'],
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
    : `<span class="none">No reviews yet</span>`;

  const distance = p.distance_km != null
    ? `<span class="distance">${formatDistance(p.distance_km)}</span>`
    : '<span></span>';

  const mine = p.my_rating
    ? `<span class="mine">Mine: ${stars(p.my_rating)}
         <small>${formatDate(p.date_visited)}</small></span>`
    : '<span></span>';

  return `
    <article class="pub" data-id="${p.id}" tabindex="0" role="button"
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
  if (state.loading && !state.pubs.length) {
    list.innerHTML = '';
    $('#result-count').textContent = 'Loading…';
    return;
  }

  list.innerHTML = state.pubs.map(pubCard).join('');
  $('#empty').hidden = state.pubs.length > 0;

  const n = state.pubs.length;
  $('#result-count').textContent =
    `${n} pub${n === 1 ? '' : 's'}${state.origin ? ` · sorted from ${state.origin.postcode.toUpperCase()}` : ''}`;

  // Be honest about data quality. If we had to estimate the coordinates,
  // say so rather than quietly showing a distance that could be a mile out.
  const note = $('#origin-note');
  if (state.origin && state.origin.source === 'approx-district') {
    note.innerHTML = `<span class="warn">Heads up:</span> couldn't reach the postcode service, so distances are estimated from the postcode district and may be off by up to a mile.`;
    note.hidden = false;
  } else if (state.origin) {
    note.textContent = `Measuring from ${state.origin.postcode.toUpperCase()}. Distances are straight-line, not walking routes.`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

/* ------------------------------------------------------------------ *
 * Detail view
 * ------------------------------------------------------------------ */

const dialog = $('#detail');

async function openPub(id) {
  const res = await fetch(`/api/pubs/${id}`);
  if (!res.ok) return toast('Could not load that pub');
  const pub = await res.json();

  // Grab the summary row we already have, so the dialog can show the average
  // without recomputing it.
  const summary = state.pubs.find((p) => p.id === pub.id) || {};

  const shareText =
    `${pub.name}, ${pub.area || 'Coventry'} (${pub.postcode})` +
    (pub.visit ? ` — my rating ${pub.visit.rating}/5` : '') +
    (summary.avg_rating ? ` — rated ${summary.avg_rating}/5 by ${summary.review_count} people` : '') +
    ` · found on Coventry Pubs`;

  const shareUrl = `${location.origin}/?pub=${pub.id}`;

  // Share links are plain URLs — no SDK, no tracking script, works everywhere.
  //   WhatsApp: wa.me/?text=...        (opens the app on mobile, web on desktop)
  //   Facebook: sharer.php?u=...&quote=...
  // Facebook only reads `u`; it pulls the description from the page's own
  // Open Graph tags, which is why the quote may not always show.
  const waHref = `https://wa.me/?text=${encodeURIComponent(shareText + ' ' + shareUrl)}`;
  const fbHref = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}&quote=${encodeURIComponent(shareText)}`;
  const mapsHref = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(pub.name + ', ' + pub.postcode)}`;

  const reviewsHtml = pub.reviews.length
    ? pub.reviews.map((r) => `
        <div class="review">
          <div class="review-head">
            <strong>${esc(r.author)}</strong>
            <span class="when">${new Date(r.created_at + 'Z').toLocaleDateString('en-GB')}</span>
          </div>
          <div class="stars">${stars(r.rating)}</div>
          ${r.comment ? `<p>${esc(r.comment)}</p>` : ''}
        </div>`).join('')
    : '<p class="where">No public reviews yet. Be the first.</p>';

  const v = pub.visit;
  const today = new Date().toISOString().slice(0, 10);

  $('#detail-body').innerHTML = `
    <h2>${esc(pub.name)}</h2>
    <p class="where">${esc(pub.address)} · ${esc(pub.postcode)}${pub.area ? ' · ' + esc(pub.area) : ''}</p>
    ${pub.description ? `<p>${esc(pub.description)}</p>` : ''}

    <h3>Facilities</h3>
    <div class="facility-toggles">
      ${[
        ['food', '🍽️ Food'],
        ['garden', '🌳 Garden'],
        ['free_parking', '🅿️ Free parking'],
        ['real_ale', '🛢️ Real ale'],
        ['dog_friendly', '🐕 Dogs'],
      ].map(([key, label]) => `
        <label class="chip">
          <input type="checkbox" data-facility="${key}" ${pub[key] ? 'checked' : ''}>
          <span>${label}</span>
        </label>`).join('')}
    </div>
    ${pub.facilities_verified ? '' : '<p class="where" style="margin-top:8px">These facilities are unconfirmed — tick or untick to correct them.</p>'}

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
            `<option value="${n}" ${v && v.rating === n ? 'selected' : ''}>${stars(n)} ${n}</option>`).join('')}
        </select>
      </div>
      <div>
        <label for="visit-date">Date visited</label>
        <input type="date" id="visit-date" value="${v ? v.date_visited : today}" max="${today}">
      </div>
      <div class="full">
        <label for="visit-notes">Private notes</label>
        <textarea id="visit-notes" placeholder="Who you were with, what you drank, whether you'd go back…">${esc(v ? v.notes : '')}</textarea>
      </div>
      <div class="full form-actions">
        <button type="submit" class="btn btn-primary">${v ? 'Update my visit' : 'Mark as visited'}</button>
        ${v ? '<button type="button" class="btn btn-quiet" id="visit-delete">Remove</button>' : ''}
      </div>
    </form>

    <h3>Public reviews${pub.reviews.length ? ` (${pub.reviews.length})` : ''}</h3>
    ${reviewsHtml}

    <h3>Add a public review</h3>
    <form id="review-form" class="form-grid">
      <div>
        <label for="review-author">Your name</label>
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
  // Facility corrections — save immediately on toggle.
  $('#detail-body').querySelectorAll('[data-facility]').forEach((box) => {
    box.addEventListener('change', async () => {
      const body = {};
      $('#detail-body').querySelectorAll('[data-facility]').forEach((b) => {
        body[b.dataset.facility] = b.checked;
      });
      await fetch(`/api/pubs/${pub.id}/facilities`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      toast('Facilities updated');
      load();
    });
  });

  $('#copy-link').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast('Link copied');
    } catch {
      toast(shareUrl);
    }
  });

  $('#visit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await fetch(`/api/pubs/${pub.id}/visit`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rating: Number($('#visit-rating').value),
        date_visited: $('#visit-date').value,
        notes: $('#visit-notes').value,
      }),
    });
    if (!res.ok) return toast((await res.json()).error || 'Could not save');
    toast('Visit saved');
    await load();
    await loadStats();
    openPub(pub.id);
  });

  const del = $('#visit-delete');
  if (del) {
    del.addEventListener('click', async () => {
      await fetch(`/api/pubs/${pub.id}/visit`, { method: 'DELETE' });
      toast('Visit removed');
      await load();
      await loadStats();
      openPub(pub.id);
    });
  }

  $('#review-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#review-error');
    err.hidden = true;

    const res = await fetch(`/api/pubs/${pub.id}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        author: $('#review-author').value,
        rating: Number($('#review-rating').value),
        comment: $('#review-comment').value,
      }),
    });

    if (!res.ok) {
      err.textContent = (await res.json()).error || 'Could not post that';
      err.hidden = false;
      return;
    }
    toast('Review posted');
    await load();
    await loadStats();
    openPub(pub.id);
  });
}

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

/**
 * Debounce: wait until the user stops typing before hitting the server.
 * Without this, "Gatehouse" fires nine requests and they can come back out
 * of order, so the list flickers and sometimes settles on the wrong result.
 */
function debounce(fn, ms = 280) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

$('#search').addEventListener('input', debounce((e) => {
  state.search = e.target.value.trim();
  load();
}));

$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  load();
});

function applyPostcode() {
  state.postcode = $('#postcode').value.trim();
  if (state.postcode && state.sort !== 'distance') {
    // If someone bothers to type a postcode, sorting by distance is almost
    // certainly what they wanted. Small touch, big difference in feel.
    state.sort = 'distance';
    $('#sort').value = 'distance';
  }
  load();
}

$('#postcode-go').addEventListener('click', applyPostcode);
$('#postcode').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') applyPostcode();
});

document.querySelectorAll('[data-filter]').forEach((box) => {
  box.addEventListener('change', () => {
    state.filters[box.dataset.filter] = box.checked;
    load();
  });
});

document.querySelectorAll('input[name="visited"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    state.visited = radio.value;
    load();
  });
});

$('#clear').addEventListener('click', () => {
  Object.keys(state.filters).forEach((k) => { state.filters[k] = false; });
  state.visited = '';
  state.search = '';
  state.postcode = '';
  state.sort = 'popularity';

  document.querySelectorAll('[data-filter]').forEach((b) => { b.checked = false; });
  $('#search').value = '';
  $('#postcode').value = '';
  $('#sort').value = 'popularity';
  document.querySelector('input[name="visited"][value=""]').checked = true;

  load();
});

// One listener on the container instead of one per card. Event delegation:
// cards get replaced on every render, and a listener on the parent survives
// that. Attaching to each card would leak listeners and stop working.
list.addEventListener('click', (e) => {
  const card = e.target.closest('.pub');
  if (card) openPub(card.dataset.id);
});
list.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    const card = e.target.closest('.pub');
    if (card) { e.preventDefault(); openPub(card.dataset.id); }
  }
});

$('#detail-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  // Clicking the backdrop closes. The dialog element itself fills the
  // backdrop area, so comparing the target to the dialog detects it.
  if (e.target === dialog) dialog.close();
});

/* ------------------------------------------------------------------ *
 * Start
 * ------------------------------------------------------------------ */

(async function init() {
  await Promise.all([load(), loadStats()]);

  // Deep link: /?pub=12 opens straight to that pub, which is what makes the
  // shared WhatsApp and Facebook links actually useful.
  const wanted = new URLSearchParams(location.search).get('pub');
  if (wanted) openPub(wanted);
})();
