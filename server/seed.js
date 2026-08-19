/**
 * seed.js — fills an empty database with the starting pub list.
 *
 * Run with:  npm run seed
 * Wipe and start over with:  npm run seed -- --reset
 *
 * Seed scripts are worth writing early. They mean you can throw the database
 * away whenever it gets into a weird state, which makes you far braver about
 * experimenting with the schema.
 */

const fs = require('fs');
const path = require('path');
const db = require('./db');
const { backfillPubCoordinates } = require('./geocode');

const reset = process.argv.includes('--reset');

if (reset) {
  console.log('  wiping existing data...');
  db.exec('DELETE FROM reviews; DELETE FROM visits; DELETE FROM pubs;');
}

const pubs = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'data', 'pubs.json'), 'utf8')
);

// INSERT OR IGNORE relies on the UNIQUE(name, postcode) constraint in the
// schema: running this twice adds nothing the second time. Making a script
// safe to re-run ("idempotent") saves a lot of pain later.
const insert = db.prepare(`
  INSERT OR IGNORE INTO pubs
    (name, address, postcode, area, website, description,
     food, garden, free_parking, dog_friendly, real_ale, facilities_verified)
  VALUES
    (@name, @address, @postcode, @area, @website, @description,
     @food, @garden, @free_parking, @dog_friendly, @real_ale, @facilities_verified)
`);

const insertAll = db.transaction((rows) => rows.forEach((r) => insert.run(r)));
insertAll(pubs);

console.log(`  ${db.prepare('SELECT COUNT(*) AS n FROM pubs').get().n} pubs in the database`);

/**
 * A handful of opening reviews so "sort by popularity" has something to
 * chew on the first time you open the app. Delete this block once real
 * reviews start arriving.
 */
if (db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n === 0) {
  const sample = [
    ['The Old Windmill', 'Jules', 5, 'Ancient, wonky and completely brilliant. Sit in the back snug.'],
    ['The Old Windmill', 'Dan H', 5, 'Best pub in the city and it is not close.'],
    ['The Old Windmill', 'Priya', 4, 'Gets rammed on a Friday but worth the squeeze.'],
    ['The Old Windmill', 'Tom', 5, 'Proper old boozer. Cask was spot on.'],
    ['Gatehouse Tavern', 'Sam', 5, 'That garden in the sun is hard to beat.'],
    ['Gatehouse Tavern', 'Nicola', 4, 'Good food, friendly staff, rugby on the telly.'],
    ['Gatehouse Tavern', 'Ash', 4, 'Awning means the garden still works when it rains. Sensible.'],
    ['The Golden Cross', 'Ellie', 4, 'Beautiful building, decent pint, bit loud later on.'],
    ['The Golden Cross', 'Marcus', 5, 'History everywhere you look.'],
    ['Twisted Barrel Brewery & Tap House', 'Kev', 5, 'Fantastic beer and FarGo is a great spot.'],
    ['Twisted Barrel Brewery & Tap House', 'Beth', 4, 'All vegan and you would never know.'],
    ['The Greyhound Inn', 'Rob', 5, 'The sandwiches are absurd. Canal setting is lovely.'],
    ['The Greyhound Inn', 'Angela', 5, 'Worth the trip out. Big car park too.'],
    ['The White Lion', 'Chris', 4, 'Proper country pub feel, ten minutes from town.'],
    ['The White Lion', 'Fiona', 5, 'Garden is gorgeous and they love dogs.'],
    ['The Biggin Hall', 'Pete', 4, 'Lovely old interior, well-kept ale.'],
    ['The Broomfield Tavern', 'Sky Blue Steve', 5, 'Match day institution.'],
    ['The Red Lion', 'Hannah', 4, 'The garden huts are a great idea in winter.'],
    ['The Phoenix', 'Leo', 4, 'Food until 10pm is genuinely useful.'],
    ['The Castle Grounds', 'Maya', 4, 'Nice spot, good view over towards the Herbert.'],
    ['The Nursery Tavern', 'Gordon', 5, 'Three rooms, proper pub, no nonsense.'],
    ['The Royal Oak', 'Jen', 4, 'Earlsdon at its best. Patio is a suntrap.'],
    ['Dhillon’s Spire Bar', 'Owen', 4, 'Drinking in a church spire never gets old.'],
    ['Town Wall Tavern', 'Clare', 5, 'The tiny front snug is the best seat in Coventry.'],
    ['Town Wall Tavern', 'Ade', 4, 'Great pies, great pints.'],
    ['The City Arms', 'Baz', 3, 'It is a Spoons. Does what a Spoons does.'],
    ['The Earl of Mercia', 'Ruth', 3, 'Cheap and cheerful, lovely old bank building.'],
    ['The Flying Standard', 'Nathan', 3, 'Fine for a first round.'],
  ];

  const pubIdByName = new Map(
    db.prepare('SELECT id, name FROM pubs').all().map((p) => [p.name, p.id])
  );
  const addReview = db.prepare(
    'INSERT INTO reviews (pub_id, author, rating, comment) VALUES (?, ?, ?, ?)'
  );
  const addAll = db.transaction((rows) => {
    for (const [name, author, rating, comment] of rows) {
      const id = pubIdByName.get(name) ?? pubIdByName.get(name.replace(/’/g, "'"));
      if (id) addReview.run(id, author, rating, comment);
    }
  });
  addAll(sample);

  console.log(`  ${db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n} sample reviews added`);
}

backfillPubCoordinates().then(() => {
  console.log('  done. run `npm start` to launch the app.\n');
});
