# Coventry Pubs

A pub guide for Coventry: 48 real pubs, star ratings, your own private ratings
and visit notes, and sorting by popularity, distance from your postcode, or
when you last went.

Built as a teaching project — every file is commented to explain *why* it's
written that way, not just what it does. Read it in the order below and it
doubles as a walkthrough of how a small full-stack app fits together.

**→ [GITHUB.md](GITHUB.md) has the step-by-step for pushing this to GitHub,
publishing it free on GitHub Pages, and setting up Gist sync.**

---

## Two versions, one repo

| | Node version | Static version |
|---|---|---|
| **Folders** | `server/` + `public/` | `docs/` |
| **Run with** | `npm start` | open `docs/index.html`, or GitHub Pages |
| **Data in** | SQLite (`data/pubs.db`) | your browser + a GitHub Gist |
| **Needs a server** | yes | no |

They render the same screen from the same pub list. What differs is where the
data lives and who does the work — the Node version filters and sorts in SQL
on the server, the static version does it in JavaScript in the browser.

Comparing `public/app.js` against `docs/app.js` is the most useful thing in
this repo: the rendering is nearly identical, and only the data layer changed.
That's what a clean frontend/backend boundary buys you.

---

## Running it

You need [Node.js](https://nodejs.org) 18 or newer. Then:

```bash
npm install     # fetch express + better-sqlite3
npm run seed    # create the database and fill it with pubs
npm start       # http://localhost:3000
```

Other commands:

```bash
npm run dev           # same, but restarts when you edit a file
npm run reset         # wipe the database and start over
npm test              # end-to-end tests for the Node version (server must be running)

npm run build:static  # regenerate docs/pubs-data.js from data/pubs.json
npm run test:static   # end-to-end tests for the GitHub Pages version
```

Both test commands need Playwright's browser the first time:
`npx playwright install chromium`.

For the static version you don't need any of this — open `docs/index.html`
in a browser, or serve the folder with `npx serve docs`.

---

## How it's put together

```
public/          the frontend — runs in the browser
  index.html       structure
  styles.css       looks
  app.js           behaviour

server/          the backend — runs in Node
  index.js         Express routes (the API)
  db.js            SQLite schema and connection
  geocode.js       postcodes -> coordinates, distance maths
  seed.js          fills an empty database

docs/            the static version — this is what GitHub Pages serves
  index.html       same screen, plus a sync panel
  app.js           the API's job, done in the browser
  store.js         localStorage + GitHub Gist sync
  pubs-data.js     GENERATED — don't edit, run npm run build:static
  styles.css

data/
  pubs.json        the source pub list (committed)
  pubs.db          the live database (generated, gitignored)

scripts/
  browser-test.js  end-to-end tests for the Node version
  static-test.js   end-to-end tests for the static version
  build-static.js  generates docs/pubs-data.js
```

There are two programs here, not one. The **backend** owns the data and
speaks JSON. The **frontend** owns the screen and knows nothing about SQL.
They meet at the `/api` URLs and nowhere else.

That boundary is the single most useful thing to internalise from this
project. Because it exists, you could throw away `public/` and write a React
app, or an iPhone app, and `server/` wouldn't change by a line.

### The request, end to end

Tick the "Free parking" filter and this happens:

1. `app.js` sets `state.filters.parking = true` and calls `load()`
2. `load()` builds `GET /api/pubs?sort=popularity&parking=1`
3. Express matches the route in `server/index.js`
4. It builds a SQL query with `p.free_parking = 1` in the WHERE clause
5. SQLite returns matching rows, joined to their reviews and your visits
6. Node scores each pub for popularity and sorts
7. JSON goes back to the browser
8. `render()` rebuilds the card list from the response

Eight steps, four languages (JS, SQL, HTML, CSS). Every web app you'll ever
build is a variation on this loop.

---

## Read the code in this order

**1. `server/db.js`** — the schema. Start here; the shape of the data
determines everything else. Note the three-table split: `pubs` for facts,
`reviews` for what the public said, `visits` for your private ratings.
Understanding *why* those are separate is worth more than the rest of the
project combined.

**2. `server/index.js`** — the API. Look at `GET /api/pubs` and the
Bayesian popularity score. Sorting purely by average rating is the obvious
approach and it's wrong; the comments explain why.

**3. `server/geocode.js`** — talking to someone else's server. Caching,
batching, timeouts, and what your app does when the API is down.

**4. `public/app.js`** — the frontend. The `state -> render() -> DOM` loop
at the top is the whole architecture. React is a more sophisticated version
of exactly this.

**5. `scripts/browser-test.js`** — testing. Also a record of three real bugs
found while writing it (see below).

---

## Ideas worth stealing for your next project

**Bayesian popularity.** A pub with one 5-star review shouldn't outrank a pub
with forty reviews averaging 4.6. The fix is to start everything at the site
average and let volume earn its way up. See `popularityScore()`.

**Graceful degradation.** The app geocodes postcodes via `postcodes.io`. If
that's unreachable it falls back to approximate postcode-district centres,
records that it did so, and the UI says "~2 mi (estimated)" instead of
pretending to 0.1-mile precision. Ask of every external call: *what does the
user see when this is down?*

**Escape user input.** `esc()` in `app.js` is four lines and it's the
difference between a working site and one where any visitor can run
JavaScript in everyone else's browser. There's a test that fires a real XSS
payload at it.

**Validate on the server.** Client-side checks are a convenience for honest
users. Anyone can `curl` your API directly, so the rules live in
`server/index.js` too.

**Debounce your inputs.** Typing "Gatehouse" fires nine requests without it,
and they can come back out of order.

**Event delegation.** One click listener on the container, not one per card.
Cards get replaced on every render; listeners attached to them would leak.

**Make seed scripts re-runnable.** `INSERT OR IGNORE` plus a `UNIQUE`
constraint means running `npm run seed` twice is harmless. Being able to
throw the database away makes you much braver about changing the schema.

---

## Four bugs the tests caught

Worth reading, because they're all mistakes that *look* like passing tests.

**1. The security test that tested nothing.** The XSS check posted to
`/api/pubs/1`. But SQLite's `AUTOINCREMENT` keeps counting across a
`DELETE`-based reset, so after a couple of reseeds the ids started at 90.
Pub 1 didn't exist. The request 404'd, no payload was ever stored, and the
test reported PASS. A test that can't fail is worse than no test at all.

**2. "The first card" moved.** A later check clicked the first card again
after posting reviews — but posting reviews changed the popularity ranking,
so it was a different pub. Fixed by re-opening via the `?pub=` deep link,
which also exercises the share URLs.

**3. Clicking an invisible element.** The filter chips hide the real
`<input>` with `opacity: 0` so the label can be styled. Playwright refused to
click it — correctly, because a user can't either. The fix was to click the
label. Tests that reach for hidden elements pass while the UI is broken.

**4. The failing test was the test's fault.** The Gist merge test failed with
a review missing. The app was fine — the fake GitHub API in `static-test.js`
had no `PATCH` branch, so the second browser's write was accepted and thrown
away by the mock. When a test goes red, check the harness before you start
changing working code.

---

## What's deliberately not here

Be clear-eyed about this: **it runs on your machine only.** The "public"
reviews are public to anyone who can reach your laptop, which is you.

To make it genuinely shared you'd need, roughly in order:

1. **Deploy it.** Render, Railway and Fly.io all take a Node app with a
   Dockerfile or a start command. Budget an afternoon for the first one.
2. **Swap SQLite for Postgres.** SQLite is a file; most hosts wipe the disk
   on every deploy, so your reviews would vanish. The SQL barely changes.
3. **Add accounts.** Right now `visits` assumes one user. You'd add a
   `users` table and a `user_id` column on `visits`. The schema was designed
   so this is an additive change, not a rewrite.
4. **Rate-limit and moderate.** An open review form on the public internet
   attracts spam within days. `express-rate-limit` is the usual first step.

Also missing on purpose: photo uploads (the "photo gallery" link goes to
Google Maps rather than hosting images, which is a whole subsystem), real
walking routes (distances are straight-line), and any automated check that a
pub still exists.

---

## Data sources

Pub names, addresses and postcodes are compiled from the
[Coventry & District CAMRA pub guide](https://coventry.camra.org.uk/pubguide),
with descriptions and facility details from
[CoventryLive](https://www.coventrytelegraph.net/whats-on/best-beer-gardens-coventry-visit-26869139).
Postcodes are resolved to coordinates by [postcodes.io](https://postcodes.io).

Facility flags for pubs marked unverified are best guesses — the app lets
anyone correct them, and the UI shows unverified ones in a lighter style.
The 28 seed reviews are illustrative placeholders, not real opinions; delete
them from `server/seed.js` once you have real ones.

## Licence

MIT. Do what you like with it.
