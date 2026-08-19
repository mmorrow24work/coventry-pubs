# Getting this on GitHub

Three parts. Do them in order — each one works on its own, so you can stop
after any of them.

1. [Push the code to GitHub](#1-push-the-code) — 10 minutes
2. [Publish the live site with GitHub Pages](#2-publish-the-site) — 5 minutes
3. [Set up Gist sync](#3-set-up-gist-sync) so your ratings follow you between
   browsers — 5 minutes

---

## First, the thing that trips everyone up

**GitHub Pages cannot run the Node version of this app.** Pages is a static
file host: it serves HTML, CSS and JavaScript to a browser and that's all. It
does not run Node, it does not run Express, and there is nowhere to keep a
SQLite file. Anything ending in "and then my server does X" is out of scope.

So this repo contains two versions of the same app:

| | `server/` + `public/` | `docs/` |
|---|---|---|
| **Runs on** | your machine (`npm start`) | GitHub Pages, free, forever |
| **Data lives in** | SQLite file | your browser + a GitHub Gist |
| **Shared with others** | yes, if you deploy it | no — each browser has its own copy |
| **Needs a server** | yes | no |

The `docs/` version is what goes live. The Node version stays in the repo as
the thing you learn backends on, and as the starting point if you ever want a
genuinely shared site.

---

## 1. Push the code

### One-time setup

Install git if you haven't (`git --version` to check), then tell it who you
are. This gets stamped on every commit you ever make:

```bash
git config --global user.name "Mick Morrow"
git config --global user.email "mmorrow24work@gmail.com"
```

Install the GitHub CLI — it handles login and repo creation without you
touching the website. On Mac: `brew install gh`. On Ubuntu/WSL:
`sudo apt install gh`. Then:

```bash
gh auth login
```

Pick **GitHub.com** → **HTTPS** → **Login with a web browser**, and paste the
code it gives you. You only do this once per machine.

### Create the repo and push

From inside the project folder:

```bash
cd coventry-pubs

# The zip already contains a git repo with one commit, so this is ready to go.
# If you're starting from loose files instead, run these first:
#   git init -b main
#   git add -A
#   git commit -m "Initial commit"

gh repo create coventry-pubs --public --source=. --push
```

That creates the repo on GitHub and pushes in one command. It'll print the
URL. Open it — your code is online.

<details>
<summary>Doing it without the <code>gh</code> CLI</summary>

Create an empty repo at [github.com/new](https://github.com/new) — **no**
README, **no** .gitignore, since you already have both. Then:

```bash
git remote add origin https://github.com/YOUR-USERNAME/coventry-pubs.git
git branch -M main
git push -u origin main
```

It'll ask for a password. GitHub stopped accepting account passwords in 2021 —
you need a [personal access token](https://github.com/settings/tokens) with
the `repo` scope, pasted where the password goes.
</details>

### From now on

The loop you'll run a hundred times a week:

```bash
git status                    # what have I changed?
git diff                      # show me exactly what changed
git add -A                    # stage everything
git commit -m "Add pub search"  # save a snapshot, with a note
git push                      # send it to GitHub
```

Commit early and often. A commit is a save point you can return to, and small
commits with clear messages are what make the history useful six months later.
"Fix stuff" is a wasted opportunity; "Fix distance sort putting unlocated pubs
first" tells you something.

**Never commit secrets.** Not your GitHub token, not API keys, not passwords.
Git history is permanent and public — deleting the file in a later commit does
not remove it, and bots scan public repos for leaked tokens within minutes.
The `.gitignore` in this project already excludes `.env` and the database file.

---

## 2. Publish the site

The static build is already in `docs/`, which GitHub Pages can serve directly
with no build step and no GitHub Actions.

1. Go to your repo on github.com
2. **Settings** → **Pages** (left sidebar)
3. Under **Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: **main**, folder: **/docs**
4. **Save**

Wait a minute or two, then visit:

```
https://YOUR-USERNAME.github.io/coventry-pubs/
```

That URL is now permanent and free. Every `git push` to `main` updates the
live site within a minute or so.

### If you edit the pub list

`docs/pubs-data.js` is generated from `data/pubs.json`. Don't edit it by hand —
edit the JSON and regenerate:

```bash
npm run build:static
git add -A && git commit -m "Add new pubs" && git push
```

### If the site 404s or looks unstyled

- **404**: Pages can take a few minutes on first deploy. Check
  Settings → Pages says "Your site is live at…". Confirm the folder is
  `/docs` and not `/ (root)`.
- **Unstyled**: usually a path problem. All the paths in `docs/index.html`
  are relative (`styles.css`, not `/styles.css`) precisely because Pages
  serves from a subfolder — `/styles.css` would look for it at the root of
  your github.io domain and miss.

---

## 2b. Put it on your own domain (Cloudflare)

Optional, but it's a nicer URL and it takes about ten minutes.

### The error you'll hit first

> Content for CNAME record is invalid.

Cloudflare is rejecting the **target**, not the name. A CNAME's target is a
*hostname* and nothing else. No `https://`, no path, no trailing slash — those
are parts of a URL, and DNS has no concept of a URL. DNS answers exactly one
question: "what does this name resolve to?" Paths are the web server's
business, and the web server hasn't been reached yet at that point.

| | |
|---|---|
| ❌ What you entered | `https://mmorrow24work.github.io/coventry-pubs/` |
| ✅ What it wants | `mmorrow24work.github.io` |

Note the repo name is gone too. The target is your GitHub *user* subdomain —
never `user.github.io/repo`. GitHub works out which repo to serve from the
`Host` header the browser sends, which is why the next step matters.

### The record

In the Cloudflare dashboard, **DNS** → **Records** → **Add record**:

| Field | Value |
|---|---|
| Type | `CNAME` |
| Name | `coventry-pubs` |
| Target | `mmorrow24work.github.io` |
| Proxy status | **DNS only** (grey cloud) |
| TTL | Auto |

Name is just the subdomain label — Cloudflare appends `coldwire.uk` for you.
Typing the full `coventry-pubs.coldwire.uk` also works; it won't double it up.

**Leave the proxy off for now.** With the orange cloud on, requests hit
Cloudflare instead of GitHub, and GitHub can't complete the Let's Encrypt
challenge it uses to issue your certificate. Turn it on later if you want
Cloudflare's caching — after the cert exists.

### Tell GitHub about the domain

DNS now points at GitHub, but GitHub is hosting a lot of sites and needs to
know this name is yours. Two ways, and you only need one:

**Already done for you:** there's a `docs/CNAME` file in this repo containing
`coventry-pubs.coldwire.uk`. Push it and GitHub picks it up. If you want a
different domain, edit that file.

**Or via the website:** repo → **Settings** → **Pages** → **Custom domain**,
type `coventry-pubs.coldwire.uk`, **Save**. GitHub then writes that same file
for you.

The file has to sit in the root of your *publishing source*. This repo
publishes from `/docs`, so it's `docs/CNAME`, not `CNAME` at the top level.
Putting it in the wrong place is a common and quite baffling failure.

### The path disappears — this surprises people

Once the custom domain is live, your site is served at the **root** of that
subdomain:

```
https://coventry-pubs.coldwire.uk/          ← your site
https://coventry-pubs.coldwire.uk/coventry-pubs/   ← 404
```

The `/coventry-pubs/` path only existed to separate your repos from each
other on the shared `mmorrow24work.github.io` domain. Your subdomain serves
one site, so there's nothing to separate. The old URL 301-redirects to the
new one, so links you've already shared keep working.

No code changes needed — every asset path in `docs/index.html` is relative
(`styles.css`, not `/styles.css`), so the app works at either depth. That
wasn't luck; absolute paths are exactly what breaks when a site moves.

### Set the SSL mode, or you'll get a redirect loop

Cloudflare → **SSL/TLS** → **Overview** → set encryption mode to **Full**.

If it's on **Flexible**, Cloudflare talks to GitHub over plain HTTP. GitHub
sees an insecure request and redirects to HTTPS. That lands back at
Cloudflare, which strips it to HTTP again, and round it goes until the
browser gives up with `ERR_TOO_MANY_REDIRECTS`. **Full** means Cloudflare
talks to GitHub over HTTPS and everyone's happy.

### Then wait, and tick the box

Back in **Settings** → **Pages**, you'll see "DNS check in progress". Give it
a few minutes — occasionally up to an hour. When the certificate has been
issued, the **Enforce HTTPS** checkbox becomes available. Tick it.

Check it from a terminal rather than guessing:

```bash
dig +short coventry-pubs.coldwire.uk        # should show github.io addresses
curl -sI https://coventry-pubs.coldwire.uk  # should be HTTP/2 200
```

### When it doesn't work

| Symptom | Almost always |
|---|---|
| "Content for CNAME record is invalid" | A URL in the target field. Hostname only. |
| "Domain does not resolve to the GitHub Pages server" | DNS hasn't propagated yet, or the proxy is on. Wait, or switch to DNS only. |
| "Certificate not yet created" for over an hour | Remove the custom domain in Settings → Pages, save, re-add it. This re-triggers issuance. |
| `ERR_TOO_MANY_REDIRECTS` | Cloudflare SSL mode is Flexible. Set it to Full. |
| 404 at the domain root | The `CNAME` file isn't in `docs/`, or Pages isn't set to deploy from `/docs`. |
| Site loads but unstyled | An absolute path (`/styles.css`) crept in somewhere. Make it relative. |
| HTTPS never works, everything else fine | You have a CAA record on `coldwire.uk` that doesn't allow `letsencrypt.org`. Add one, or remove the CAA records. |

One more: if you'd rather use the bare `coldwire.uk` instead of a subdomain,
a CNAME won't do — the DNS standard doesn't allow one at a zone apex. You'd
need A records pointing at GitHub's four Pages IPs, or Cloudflare's
"CNAME flattening", which fakes it for you.

---

## 3. Set up Gist sync

Your ratings are saved in the browser you made them in. A Gist is a small
JSON file on GitHub, so the app can push your ratings up and pull them down
somewhere else. Free, versioned, and no server needed.

### Make a token

Go to
[github.com/settings/tokens](https://github.com/settings/tokens/new?scopes=gist&description=Coventry%20Pubs).

- Tick **`gist`** and **nothing else**
- Set an expiry — 90 days is sensible; you can always make another
- Generate, then copy it. GitHub shows it once and never again.

**Why the scope matters:** this token is stored in your browser, and it will
be on a public web page. Scoped to `gist`, the worst case is someone messing
with your Gists. Scoped to `repo`, the worst case is someone with write
access to all your code. Give a token the least power that gets the job done —
that principle has a name, *least privilege*, and it applies everywhere.

### Connect it

1. Open your live site, click **Sync** in the top right
2. Paste the token, hit **Save** — it should say "Connected as yourname"
3. Click **Create a new Gist** — this makes a secret Gist and remembers its ID
4. Click **↑ Save to Gist**

On your other browser or phone:

1. Open the same URL, click **Sync**
2. Paste the same token
3. Paste the Gist ID (it's in the Gist's URL, or on the first browser's Sync panel)
4. Click **↓ Replace from Gist**

Done. The dot next to **Sync** tells you where you stand: grey means not
connected, amber means you have unsaved changes, green means everything's in
the Gist.

### Push, Merge, Replace

| Button | Does | Use when |
|---|---|---|
| **↑ Save to Gist** | local wins | you've been rating on one browser |
| **⇅ Merge** | combines both, newest wins per pub | you've added things in two places |
| **↓ Replace from Gist** | remote wins, local is destroyed | setting up a new browser |

**Merge** is the one to reach for if you're unsure. If you push from browser B
while browser A has newer changes in the Gist, the app stops and asks rather
than silently destroying them.

### Honest limitations

- A "secret" Gist is unlisted, **not private**. Anyone with the URL can read
  it. Don't put anything you'd mind being seen in your pub notes.
- The whole file is rewritten on every sync. Fine for one person; it would
  fall over with two people editing at once.
- If you clear your browser data you lose the token and the local copy. The
  Gist survives — re-enter the token and Gist ID and pull it back.
- Tokens expire. When sync starts failing with "GitHub rejected the token",
  that's usually why. Make a new one and paste it in.

---

## Where to go next

Roughly in order of how much you'd learn per hour spent:

**Add a GitHub Action to run the tests on every push.** Create
`.github/workflows/test.yml`, have it run `npm ci` and `npm test`. You'll see
a green tick or a red cross on every commit. This is most people's first real
taste of CI and it's genuinely useful from day one.

**Put the Node version online too.** [Render](https://render.com) and
[Railway](https://railway.app) both deploy straight from a GitHub repo. You'll
hit the real problem immediately: SQLite is a file, and most hosts wipe the
disk on every deploy. Solving that — usually by switching to Postgres — teaches
you more about production than any tutorial will.

**Add real accounts.** The `visits` table already assumes one user. Adding a
`users` table and a `user_id` column is the additive change that turns this
into something several people could actually share.

**Write it in a framework.** Rebuild `docs/` in React or Svelte. Having done
`state → render() → DOM` by hand, you'll recognise exactly what the framework
is doing for you, which is a much better position than learning React first
and never knowing what it replaced.
