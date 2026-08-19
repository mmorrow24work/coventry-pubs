/**
 * store.js — where your data lives when there is no server.
 *
 * The Node version keeps reviews and visits in SQLite. Here there is no
 * backend at all, so this file plays that role: it holds everything in one
 * JSON blob in localStorage, and can push that blob to a GitHub Gist and
 * pull it back down on another browser.
 *
 * A Gist is a decent little sync store for a personal app: free, versioned,
 * and it's just a JSON file over an HTTP API. It is NOT a database — there
 * are no per-record updates and no merging, you replace the whole document
 * every time. Fine for one person's pub ratings; hopeless for a real
 * multi-user app. Knowing which of those you're building is the skill.
 */

const STORAGE_KEY = 'covpubs.data.v1';
const TOKEN_KEY = 'covpubs.token';
const GIST_KEY = 'covpubs.gistId';
const GIST_FILENAME = 'coventry-pubs.json';

const emptyData = () => ({
  version: 1,
  reviews: [],     // [{ id, pubKey, author, rating, comment, created_at }]
  visits: {},      // { [pubKey]: { rating, notes, date_visited, updated_at } }
  facilities: {},  // { [pubKey]: { food, garden, ... } } — local corrections
  updatedAt: null,
  syncedAt: null,  // updatedAt as it was at the moment of the last sync
});

/* ------------------------------------------------------------------ *
 * Local storage
 * ------------------------------------------------------------------ */

let data = load();

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyData();
    const parsed = JSON.parse(raw);
    return { ...emptyData(), ...parsed };
  } catch {
    // Corrupt or unreadable (private mode, quota, someone editing devtools).
    // Losing the data is bad; crashing on every page load is worse.
    console.warn('Could not read saved data — starting fresh');
    return emptyData();
  }
}

function persist() {
  data.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (err) {
    console.error('Could not save', err);
    throw new Error('Browser storage is full or blocked — your change was not saved');
  }
}

/* ------------------------------------------------------------------ *
 * Reading and writing
 * ------------------------------------------------------------------ */

const store = {
  all: () => data,

  reviewsFor(pubKey) {
    return data.reviews
      .filter((r) => r.pubKey === pubKey)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  },

  addReview(pubKey, { author, rating, comment }) {
    // Same validation as the server version. There's no server to enforce it
    // here, but the rules belong somewhere central either way — scattering
    // them through the UI is how you end up with inconsistent data.
    const r = Number(rating);
    if (!author || !String(author).trim()) throw new Error('Please give a name');
    if (!Number.isInteger(r) || r < 1 || r > 5) throw new Error('Rating must be 1 to 5');

    data.reviews.push({
      id: crypto.randomUUID(),
      pubKey,
      author: String(author).trim().slice(0, 60),
      rating: r,
      comment: String(comment || '').slice(0, 1000),
      created_at: new Date().toISOString(),
    });
    persist();
  },

  deleteReview(id) {
    data.reviews = data.reviews.filter((r) => r.id !== id);
    persist();
  },

  visitFor: (pubKey) => data.visits[pubKey] || null,

  saveVisit(pubKey, { rating, notes, date_visited }) {
    const r = Number(rating);
    if (!Number.isInteger(r) || r < 1 || r > 5) throw new Error('Rating must be 1 to 5');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date_visited || ''))) {
      throw new Error('Date visited must look like 2026-08-19');
    }
    data.visits[pubKey] = {
      rating: r,
      notes: String(notes || '').slice(0, 1000),
      date_visited,
      updated_at: new Date().toISOString(),
    };
    persist();
  },

  deleteVisit(pubKey) {
    delete data.visits[pubKey];
    persist();
  },

  facilitiesFor: (pubKey) => data.facilities[pubKey] || null,

  saveFacilities(pubKey, flags) {
    data.facilities[pubKey] = { ...flags, corrected: true };
    persist();
  },

  /** Everything wiped. Used by the reset button and the tests. */
  clear() {
    data = emptyData();
    persist();
  },

  stats() {
    return {
      reviews: data.reviews.length,
      visits: Object.keys(data.visits).length,
      updatedAt: data.updatedAt,
      syncedAt: data.syncedAt,
      dirty: Boolean(data.updatedAt && data.updatedAt !== data.syncedAt),
    };
  },
};

/* ------------------------------------------------------------------ *
 * GitHub Gist sync
 * ------------------------------------------------------------------ */

/**
 * About the token.
 *
 * This stores a GitHub personal access token in localStorage so the app can
 * write to your Gist. Be clear-eyed about what that means:
 *
 *  - Give it the `gist` scope and NOTHING else. A fine-grained token with
 *    "Gists: read and write" is ideal. It must not be able to touch your
 *    repos.
 *  - Anyone who can run JavaScript on this page can read that token. On a
 *    static page you control, with no third-party scripts, that risk is
 *    small — but it is not zero, which is why the scope matters.
 *  - It never goes anywhere except api.github.com. It is not in the repo,
 *    not in the Gist, and not in any URL.
 *  - If you ever paste it somewhere by accident, revoke it at
 *    github.com/settings/tokens. Revoking is free and instant.
 *
 * A real multi-user app would never do this — the token would live on a
 * server and the browser would never see it. This pattern is only acceptable
 * because the app is yours and the token can only reach your own Gists.
 */

const gist = {
  get token() { return localStorage.getItem(TOKEN_KEY) || ''; },
  set token(v) {
    if (v) localStorage.setItem(TOKEN_KEY, v.trim());
    else localStorage.removeItem(TOKEN_KEY);
  },

  get id() { return localStorage.getItem(GIST_KEY) || ''; },
  set id(v) {
    if (v) localStorage.setItem(GIST_KEY, v.trim());
    else localStorage.removeItem(GIST_KEY);
  },

  get configured() { return Boolean(this.token && this.id); },

  async api(path, options = {}) {
    const res = await fetch(`https://api.github.com${path}`, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });

    if (!res.ok) {
      // Turn GitHub's status codes into something a human can act on.
      // "Request failed" tells the user nothing; "your token expired" tells
      // them exactly what to do next.
      const detail = await res.json().catch(() => ({}));
      const message = {
        401: 'GitHub rejected the token. It may be wrong, expired, or revoked.',
        403: 'GitHub refused that. Check the token has the `gist` scope, or you may have hit the rate limit.',
        404: 'Gist not found. Check the ID, or that this token belongs to the account that owns it.',
        422: 'GitHub could not process that request.',
      }[res.status] || `GitHub returned ${res.status}`;
      throw new Error(detail.message ? `${message} (${detail.message})` : message);
    }
    return res.status === 204 ? null : res.json();
  },

  /** Confirm the token works and report which account it belongs to. */
  async whoami() {
    const me = await this.api('/user');
    return me.login;
  },

  /** Create a fresh secret Gist and remember its id. */
  async create() {
    const created = await this.api('/gists', {
      method: 'POST',
      body: JSON.stringify({
        description: 'Coventry Pubs — my ratings and visits',
        public: false, // "secret": unlisted and unsearchable, but NOT private.
                       // Anyone with the URL can read it. Don't put anything
                       // sensitive in your pub notes.
        files: { [GIST_FILENAME]: { content: JSON.stringify(data, null, 2) } },
      }),
    });
    this.id = created.id;
    data.syncedAt = data.updatedAt;
    persist();
    data.syncedAt = data.updatedAt;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return created.id;
  },

  /** Read the remote copy without applying it. */
  async fetchRemote() {
    const g = await this.api(`/gists/${this.id}`);
    const file = g.files[GIST_FILENAME];
    if (!file) throw new Error(`That Gist has no ${GIST_FILENAME} file in it`);

    // Gists over 1MB come back truncated with a raw_url to fetch instead.
    const content = file.truncated ? await (await fetch(file.raw_url)).text() : file.content;
    try {
      return JSON.parse(content);
    } catch {
      throw new Error('The Gist contains something that is not valid JSON');
    }
  },

  /**
   * Push local data up, replacing whatever is there.
   *
   * `force` skips the safety check below. Everything else about this is
   * last-write-wins: whoever syncs last overwrites the other. That's an
   * acceptable trade for one person on two browsers and completely
   * unacceptable for two people editing at once — which is the moment you
   * would need a real backend.
   */
  async push({ force = false } = {}) {
    if (!force) {
      const remote = await this.fetchRemote();
      // If the remote has moved on since our last sync, another browser
      // wrote to it. Stop and let the user decide rather than silently
      // destroying whatever that was.
      if (remote.updatedAt && data.syncedAt && remote.updatedAt > data.syncedAt) {
        const err = new Error('The Gist has newer changes from another browser.');
        err.code = 'CONFLICT';
        err.remote = remote;
        throw err;
      }
    }

    await this.api(`/gists/${this.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        files: { [GIST_FILENAME]: { content: JSON.stringify(data, null, 2) } },
      }),
    });

    data.syncedAt = data.updatedAt;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  },

  /** Replace local data with the remote copy. */
  async pull() {
    const remote = await this.fetchRemote();
    data = { ...emptyData(), ...remote };
    data.syncedAt = data.updatedAt;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    return store.stats();
  },

  /**
   * Merge remote into local instead of picking a winner.
   *
   * Reviews are append-only so they union cleanly by id. Visits and facility
   * corrections are per-pub, so the newer `updated_at` wins for each pub
   * individually. This is a "last-write-wins per field" merge — the simplest
   * strategy that doesn't lose whole browsers' worth of work.
   */
  async merge() {
    const remote = await this.fetchRemote();

    const byId = new Map(data.reviews.map((r) => [r.id, r]));
    for (const r of remote.reviews || []) if (!byId.has(r.id)) byId.set(r.id, r);
    data.reviews = [...byId.values()];

    for (const [key, theirs] of Object.entries(remote.visits || {})) {
      const mine = data.visits[key];
      if (!mine || (theirs.updated_at || '') > (mine.updated_at || '')) {
        data.visits[key] = theirs;
      }
    }

    data.facilities = { ...remote.facilities, ...data.facilities };

    persist();
    return store.stats();
  },
};

window.store = store;
window.gistSync = gist;
