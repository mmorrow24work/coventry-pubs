/**
 * static-test.js — end-to-end tests for the GitHub Pages version.
 *
 * Two things here are worth copying into your own projects:
 *
 * 1. It serves docs/ over real HTTP rather than opening file:// URLs.
 *    Browsers apply different (stricter) rules to file://, so a file:// test
 *    can fail on things that work fine when deployed, and vice versa. Test
 *    the way it will actually run.
 *
 * 2. It MOCKS the GitHub API with page.route(). The sync tests never touch
 *    api.github.com, need no token, and can't accidentally write to a real
 *    Gist. Mocking third-party APIs is how you get tests that are fast,
 *    offline-safe, and don't break when someone else's service has an outage.
 *
 * Run:  npm run test:static
 */

const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DOCS = path.join(__dirname, '..', 'docs');
const PORT = 4173;
const BASE = `http://localhost:${PORT}`;

const results = [];
function check(name, passed, detail = '') {
  results.push({ name, passed });
  console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

/* A ten-line static file server. Enough for a test harness. */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(DOCS, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(DOCS) || !fs.existsSync(file)) { res.writeHead(404); return res.end('nope'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain' });
  res.end(fs.readFileSync(file));
});

(async () => {
  await new Promise((r) => server.listen(PORT, r));

  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}
  );
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  /* ---------- fake GitHub, and a postcodes.io that's "down" ---------- */

  // A Gist that lives in memory for the duration of the test.
  let fakeGist = { id: 'abc123', content: null };

  await context.route('https://api.github.com/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();

    if (url.endsWith('/user')) {
      return route.fulfill({ json: { login: 'testuser' } });
    }
    if (url.endsWith('/gists') && method === 'POST') {
      fakeGist.content = JSON.parse(route.request().postDataJSON().files['coventry-pubs.json'].content);
      return route.fulfill({ json: { id: fakeGist.id } });
    }
    if (url.includes('/gists/') && method === 'GET') {
      return route.fulfill({
        json: {
          id: fakeGist.id,
          files: { 'coventry-pubs.json': { content: JSON.stringify(fakeGist.content || {}) } },
        },
      });
    }
    if (url.includes('/gists/') && method === 'PATCH') {
      fakeGist.content = JSON.parse(route.request().postDataJSON().files['coventry-pubs.json'].content);
      return route.fulfill({ json: { id: fakeGist.id } });
    }
    return route.fulfill({ status: 404, json: { message: 'unmocked' } });
  });

  // Simulate the postcode service being unreachable, so we test the
  // fallback path — the one that's hardest to trigger by hand.
  await context.route('https://api.postcodes.io/**', (route) => route.abort());

  await page.goto(BASE, { waitUntil: 'networkidle' });

  /* ---------- 1. renders with no backend ---------- */
  await page.waitForSelector('.pub');
  check('Renders 48 pubs with no server', await page.locator('.pub').count() === 48);
  check('Starts with no reviews', (await page.locator('.pub .none').count()) === 48);

  /* ---------- 2. adding a review changes the ranking ---------- */
  const targetName = (await page.locator('.pub h2').nth(3).textContent()).trim();
  const targetKey = await page.locator('.pub').nth(3).getAttribute('data-key');

  await page.locator('.pub').nth(3).click();
  await page.waitForSelector('dialog#detail[open]');
  await page.fill('#review-author', 'Mick');
  await page.selectOption('#review-rating', '5');
  await page.fill('#review-comment', 'Excellent.');
  await page.click('#review-form button[type="submit"]');
  await page.waitForTimeout(400);
  check('Review saves and appears', (await page.locator('.review').count()) === 1);

  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Reviewed pub jumps to the top of popularity',
    (await page.locator('.pub h2').first().textContent()).trim() === targetName);

  /* ---------- 3. personal visit ---------- */
  await page.locator('.pub').first().click();
  await page.waitForSelector('dialog#detail[open]');
  await page.selectOption('#visit-rating', '4');
  await page.fill('#visit-date', '2026-08-10');
  await page.fill('#visit-notes', 'Went with Dave.');
  await page.click('#visit-form button[type="submit"]');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  check('Visit shows on the card', (await page.locator('.mine').count()) === 1);

  /* ---------- 4. survives a reload (localStorage) ---------- */
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  check('Data survives a page reload',
    (await page.locator('.mine').count()) === 1 && (await page.locator('.pub .num').count()) === 1);

  /* ---------- 5. filters and visited state ---------- */
  await page.locator('.chip:has(input[value="only"])').click();
  await page.waitForTimeout(300);
  check('"Been" filter shows only visited pubs', (await page.locator('.pub').count()) === 1);
  await page.locator('#clear').click();
  await page.waitForTimeout(300);

  /* ---------- 6. postcode fallback when the API is down ---------- */
  await page.fill('#postcode', 'CV1 5RF');
  await page.click('#postcode-go');
  await page.waitForTimeout(900);
  check('Falls back to district estimate when postcodes.io is down',
    (await page.locator('#origin-note').textContent()).includes('estimated'));
  check('Estimated distances are labelled as approximate',
    (await page.locator('.distance').first().textContent()).includes('~'));

  /* ---------- 7. Gist sync: connect and push ---------- */
  await page.click('#open-sync');
  await page.waitForSelector('dialog#sync[open]');

  await page.fill('#token-input', 'ghp_faketoken');
  await page.click('#token-save');
  await page.waitForTimeout(400);
  check('Token validates against GitHub',
    (await page.locator('#token-who').textContent()).includes('testuser'));

  await page.click('#gist-create');
  await page.waitForTimeout(500);
  check('Creates a Gist and stores its id',
    (await page.locator('#gist-input').inputValue()) === 'abc123');

  await page.click('#sync-push');
  await page.waitForTimeout(600);
  const pushed = await page.evaluate(() => document.querySelector('#sync-error').hidden);
  check('Push to Gist succeeds', pushed);

  const badgeAfterPush = await page.locator('#sync-label').textContent();
  check('Badge reads "Synced" after pushing', badgeAfterPush === 'Synced');

  /* ---------- 8. pull into a *different* browser profile ---------- */
  // A fresh context is a genuinely separate browser as far as localStorage
  // is concerned — which is exactly the thing we're claiming works.
  const context2 = await browser.newContext();
  // Same in-memory Gist as browser 1 — that shared state is the whole point.
  // Note the PATCH branch: an earlier version of this file fell through to a
  // generic "OK" response without recording the write, so the merge test
  // failed while the app was working correctly. When a test fails, check the
  // harness before you go changing the code.
  await context2.route('https://api.github.com/**', async (route) => {
    const url = route.request().url();
    const method = route.request().method();
    if (url.endsWith('/user')) return route.fulfill({ json: { login: 'testuser' } });
    if (url.includes('/gists/') && method === 'GET') {
      return route.fulfill({
        json: { id: fakeGist.id, files: { 'coventry-pubs.json': { content: JSON.stringify(fakeGist.content) } } },
      });
    }
    if (url.includes('/gists/') && method === 'PATCH') {
      fakeGist.content = JSON.parse(route.request().postDataJSON().files['coventry-pubs.json'].content);
      return route.fulfill({ json: { id: fakeGist.id } });
    }
    return route.fulfill({ json: { id: fakeGist.id } });
  });
  await context2.route('https://api.postcodes.io/**', (route) => route.abort());

  const page2 = await context2.newPage();
  await page2.goto(BASE, { waitUntil: 'networkidle' });
  await page2.waitForSelector('.pub');
  check('Second browser starts empty', (await page2.locator('.mine').count()) === 0);

  await page2.click('#open-sync');
  await page2.waitForSelector('dialog#sync[open]');
  await page2.fill('#token-input', 'ghp_faketoken');
  await page2.click('#token-save');
  await page2.waitForTimeout(300);
  await page2.fill('#gist-input', 'abc123');
  await page2.click('#gist-save');
  await page2.waitForTimeout(400);

  page2.on('dialog', (d) => d.accept()); // the "replace everything?" confirm
  await page2.click('#sync-pull');
  await page2.waitForTimeout(700);
  await page2.keyboard.press('Escape');
  await page2.waitForTimeout(400);

  check('Ratings arrive in the second browser',
    (await page2.locator('.mine').count()) === 1 && (await page2.locator('.pub .num').count()) === 1);

  /* ---------- 9. merge keeps both sides ---------- */
  // Add a different review in browser 2, then merge. Nothing should be lost.
  await page2.locator(`.pub[data-key="${targetKey}"]`).first().click().catch(() => {});
  await page2.waitForTimeout(300);
  if (!(await page2.locator('dialog#detail[open]').count())) {
    await page2.locator('.pub').nth(1).click();
    await page2.waitForSelector('dialog#detail[open]');
  }
  await page2.fill('#review-author', 'Second Browser');
  await page2.selectOption('#review-rating', '3');
  await page2.click('#review-form button[type="submit"]');
  await page2.waitForTimeout(400);
  await page2.keyboard.press('Escape');

  await page2.click('#open-sync');
  await page2.waitForSelector('dialog#sync[open]');
  await page2.click('#sync-merge');
  await page2.waitForTimeout(700);

  const merged = fakeGist.content;
  const authors = (merged.reviews || []).map((r) => r.author).sort();
  check('Merge keeps reviews from both browsers',
    authors.includes('Mick') && authors.includes('Second Browser'),
    authors.join(', '));

  /* ---------- 10. bad token gives a useful message ---------- */
  await context2.route('https://api.github.com/user', (route) =>
    route.fulfill({ status: 401, json: { message: 'Bad credentials' } }));
  await page2.fill('#token-input', 'ghp_wrong');
  await page2.click('#token-save');
  await page2.waitForTimeout(500);
  const errText = await page2.locator('#sync-error').textContent();
  check('A rejected token explains itself in plain English',
    /rejected the token/i.test(errText), errText.slice(0, 60));

  /* ---------- 11. XSS ---------- */
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    store.addReview(PUBS[0].key, {
      author: '<img src=x onerror="window.__xss=true">',
      rating: 3,
      comment: '<script>window.__xss=true<\/script>',
    });
  });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator(`.pub[data-key="${await page.evaluate(() => PUBS[0].key)}"]`).click();
  await page.waitForTimeout(500);
  check('Hostile input is escaped, not executed',
    (await page.evaluate(() => window.__xss)) !== true);

  /* ---------- 12. mobile + console ---------- */
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  check('No horizontal overflow on a phone',
    !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));

  const real = consoleErrors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  check('No JavaScript errors', real.length === 0, real.slice(0, 2).join(' | '));

  await page.screenshot({ path: 'scripts/static-mobile.png' });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.click('#open-sync');
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'scripts/static-sync.png' });

  await browser.close();
  server.close();

  const failed = results.filter((r) => !r.passed);
  console.log(`\n  ${results.length - failed.length}/${results.length} checks passed\n`);
  process.exit(failed.length ? 1 : 0);
})();
