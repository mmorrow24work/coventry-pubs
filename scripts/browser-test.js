/**
 * browser-test.js — drives the real app in a real browser.
 *
 * This is an end-to-end test: it doesn't check functions in isolation, it
 * checks that a person can actually use the thing. Slower than unit tests
 * and more annoying to maintain, but it catches the class of bug that unit
 * tests never do — the button that isn't wired up, the dialog that won't
 * open, the CSS that hides the submit button on mobile.
 *
 * Run:  node scripts/browser-test.js       (server must already be running)
 */

const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];

function check(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`  ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

(async () => {
  // CHROME_PATH lets you point at a Chromium that's already on the machine
  // instead of letting Playwright download its own copy. Handy in CI and in
  // sandboxes. Leave it unset locally and Playwright uses its bundled build.
  const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}
  );
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });

  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  await page.goto(BASE, { waitUntil: 'networkidle' });

  /* ---------- 1. the list renders ---------- */
  await page.waitForSelector('.pub');
  const cardCount = await page.locator('.pub').count();
  check('Pub list renders', cardCount === 48, `${cardCount} cards`);

  const firstName = await page.locator('.pub h2').first().textContent();
  check('Sorted by popularity by default', firstName.includes('Greyhound'), `top: ${firstName}`);

  await page.screenshot({ path: 'scripts/shot-1-list.png', fullPage: false });

  /* ---------- 2. filtering ---------- */
  // The real <input> is visually hidden (opacity:0) so we can style the chip.
  // Click the label instead — that's what a person clicks, so that's what the
  // test should click. Tests that reach for hidden elements pass while the
  // actual UI is broken.
  const chip = (filter) => page.locator(`.chip:has(input[data-filter="${filter}"])`);

  await chip('parking').click();
  await page.waitForTimeout(500);
  const parkingCount = await page.locator('.pub').count();
  check('Free parking filter narrows results', parkingCount > 0 && parkingCount < 48,
    `${parkingCount} of 48`);

  await chip('garden').click();
  await page.waitForTimeout(500);
  const bothCount = await page.locator('.pub').count();
  check('Filters combine (AND not OR)', bothCount <= parkingCount,
    `${bothCount} with parking AND garden`);

  await page.locator('#clear').click();
  await page.waitForTimeout(500);
  check('Clear resets everything', (await page.locator('.pub').count()) === 48);

  /* ---------- 3. search ---------- */
  await page.fill('#search', 'Earlsdon');
  await page.waitForTimeout(700); // debounce is 280ms
  const searchCount = await page.locator('.pub').count();
  check('Search by area works', searchCount > 0 && searchCount < 48, `${searchCount} in Earlsdon`);
  await page.fill('#search', '');
  await page.waitForTimeout(700);

  /* ---------- 4. postcode + distance ---------- */
  await page.fill('#postcode', 'CV1 5RF');
  await page.click('#postcode-go');
  await page.waitForTimeout(900);

  const sortValue = await page.locator('#sort').inputValue();
  check('Entering a postcode switches sort to distance', sortValue === 'distance');

  const noteVisible = await page.locator('#origin-note').isVisible();
  check('Origin note explains the distance basis', noteVisible);

  const hasDistances = await page.locator('.distance').count();
  check('Distances appear on cards', hasDistances > 0, `${hasDistances} cards show distance`);

  await page.screenshot({ path: 'scripts/shot-2-distance.png' });

  /* ---------- 5. detail dialog ---------- */
  // Read the id off the card rather than assuming it's 1. SQLite's
  // AUTOINCREMENT keeps counting across a DELETE-based reset, so after a few
  // reseeds the first pub might be id 90. Hardcoding 1 made an earlier
  // version of this file "pass" a security check that was really just 404ing.
  const pubId = await page.locator('.pub').first().getAttribute('data-id');
  const pubName = (await page.locator('.pub h2').first().textContent()).trim();

  await page.locator('.pub').first().click();
  await page.waitForSelector('dialog[open]');
  check('Pub dialog opens', await page.locator('#detail').evaluate((d) => d.open));

  const waLink = await page.locator('.link-btn.wa').getAttribute('href');
  check('WhatsApp share link is well-formed',
    waLink.startsWith('https://wa.me/?text=') && waLink.length > 40);

  const fbLink = await page.locator('.link-btn.fb').getAttribute('href');
  check('Facebook share link is well-formed',
    fbLink.startsWith('https://www.facebook.com/sharer/sharer.php?u='));

  await page.screenshot({ path: 'scripts/shot-3-detail.png' });

  /* ---------- 6. posting a review ---------- */
  const before = await page.locator('.review').count();
  await page.fill('#review-author', 'Test Bot');
  await page.selectOption('#review-rating', '4');
  await page.fill('#review-comment', 'Automated test review — safe to delete.');
  await page.click('#review-form button[type="submit"]');
  await page.waitForTimeout(1100);
  const after = await page.locator('.review').count();
  check('Posting a public review works', after === before + 1, `${before} -> ${after}`);

  /* ---------- 7. server-side validation ---------- */
  const badReview = await page.evaluate(async (id) => {
    const r = await fetch(`/api/pubs/${id}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ author: '', rating: 99 }),
    });
    return r.status;
  }, pubId);
  check('Server rejects invalid review', badReview === 400, `status ${badReview}`);

  /* ---------- 8. XSS is escaped, not executed ---------- */
  await page.evaluate(async (id) => {
    await fetch(`/api/pubs/${id}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        author: '<img src=x onerror="window.__xss=true">',
        rating: 3,
        comment: '<script>window.__xss = true<\/script>',
      }),
    });
  }, pubId);
  // Re-open the SAME pub via its deep link, not "the first card again".
  // Posting those reviews changed the popularity ranking, so the first card
  // is now a different pub — an easy way to write a test that quietly checks
  // the wrong thing. This also exercises the ?pub= deep link that the
  // WhatsApp and Facebook share URLs rely on.
  await page.goto(`${BASE}/?pub=${pubId}`, { waitUntil: 'networkidle' });
  await page.waitForSelector('dialog[open]');
  await page.waitForTimeout(400);

  const deepLinked = (await page.locator('#detail-body h2').textContent()).trim();
  check('Share deep link opens the right pub', deepLinked === pubName,
    `expected ${pubName}, got ${deepLinked}`);

  const xssFired = await page.evaluate(() => window.__xss === true);
  check('Hostile review content is escaped, not executed', xssFired !== true);

  /* ---------- 9. personal visit ---------- */
  await page.selectOption('#visit-rating', '5');
  await page.fill('#visit-date', '2026-08-15');
  await page.fill('#visit-notes', 'Automated test visit.');
  await page.click('#visit-form button[type="submit"]');
  await page.waitForTimeout(1100);

  const visitSaved = await page.evaluate(async (id) => {
    const p = await (await fetch(`/api/pubs/${id}`)).json();
    return p.visit && p.visit.rating === 5 && p.visit.date_visited === '2026-08-15';
  }, pubId);
  check('Personal visit saves with rating and date', visitSaved);

  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  await page.selectOption('#sort', 'visited');
  await page.waitForTimeout(800);
  const mineShown = await page.locator('.mine').count();
  check('Sort by recently visited surfaces your visits', mineShown > 0);

  /* ---------- 10. mobile layout ---------- */
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const overflows = await page.evaluate(() =>
    document.documentElement.scrollWidth > window.innerWidth + 1);
  check('No horizontal overflow on a phone', !overflows);
  await page.screenshot({ path: 'scripts/shot-4-mobile.png', fullPage: false });

  /* ---------- 11. no console errors ---------- */
  // We deliberately fired one invalid request above, so the browser logged a
  // 400. Filter out failures we caused on purpose — a test that cries wolf
  // gets ignored, and an ignored test is worse than no test.
  const realErrors = consoleErrors.filter((e) => !/status of 400/.test(e));
  check('No JavaScript errors in the console', realErrors.length === 0,
    realErrors.slice(0, 2).join(' | '));

  await browser.close();

  const failed = results.filter((r) => !r.passed);
  console.log(`\n  ${results.length - failed.length}/${results.length} checks passed\n`);
  process.exit(failed.length ? 1 : 0);
})();
