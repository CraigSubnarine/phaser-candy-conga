// Checks js/arcade.js (the shared accounts file every game copies) in Node, with a fake Supabase: the offline score
// queue, batching, the cloud-save merge, and suggestions. Run from this game's folder: node tools/arcade-check.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const mem = {};
const inserts = [], suggestions = []; // every batch sent to the scores table, and to the feedback table
let net = 'online'; // 'online' | 'offline' | 'refuse' | 'busy'
const fakeSb = {
  auth: { onAuthStateChange() {}, getSession: () => Promise.resolve({ data: { session: null } }) },
  from: table => ({
    insert: async rows => {
      if (net === 'offline') return { error: { code: '', message: 'TypeError: Failed to fetch' } };
      if (net === 'refuse') return { error: { code: '23514', message: 'check violation' } };
      if (net === 'busy') return { error: { code: 'P0001', message: 'too many suggestions right now' } };
      (table === 'feedback' ? suggestions : inserts).push(rows);
      return { error: null };
    },
  }),
};
Object.assign(global, {
  window: { supabase: { createClient: () => fakeSb } },
  localStorage: { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); } },
  location: { origin: 'http://x', pathname: '/', search: '' },
  history: { replaceState() {} },
});
eval(fs.readFileSync(path.join(__dirname, '..', 'js', 'arcade.js'), 'utf8') + '\nglobal.createArcade = createArcade; global.mergeMax = mergeMax;');
const queue = () => JSON.parse(mem['arcade-pending'] ?? '[]');

(async () => {
  const a = createArcade('phaser-candy-conga');
  assert.strictEqual(await a.post(5), false, 'signed out: nothing posts');
  assert.strictEqual(queue().length, 0, 'signed out: nothing is queued');

  a.user = { id: 'u1' };
  net = 'offline';
  assert.strictEqual(await a.post(100, 'gauntlet'), false, 'offline: not posted');
  assert.strictEqual(queue().length, 1, 'offline: the score waits in the queue');

  net = 'online';
  mem['arcade-pending'] = JSON.stringify([...queue(), { game: 'threejs-gulp', score: 7, mode: '', seed: null, user: 'someone-else' }]);
  const posts = [a.post(200, 'level-1'), a.post(300, 'level-2')]; // posted together, as on a first sign-in
  assert.deepStrictEqual(await Promise.all(posts), [true, true], 'both report posted, though one request carried them');
  assert.strictEqual(inserts.length, 1, 'one request for the whole queue');
  assert.deepStrictEqual(inserts[0].map(r => r.score), [100, 200, 300], 'the waiting score goes up with the new ones');
  assert.ok(inserts[0].every(r => !('user' in r)), 'rows carry no user id (the database fills it in from the session)');
  assert.deepStrictEqual(queue().map(s => s.user), ['someone-else'], "another player's queued score stays for them");

  net = 'refuse';
  assert.strictEqual(await a.post(-1), false);
  assert.deepStrictEqual(queue().map(s => s.user), ['someone-else'], 'a row the database refuses is dropped, not retried forever');

  // Suggestions: anyone can send one (signed in or not), one a minute; offline or busy they wait on the device.
  const b = createArcade('phaser-candy-conga'), waiting = () => JSON.parse(mem['arcade-suggestions'] ?? '[]'), again = () => { mem['arcade-suggested'] = '0'; };
  net = 'online';
  assert.strictEqual((await b.suggest('idea', ' hi ')).ok, false, 'a suggestion needs a few words');
  assert.strictEqual((await b.suggest('idea', 'More levels please')).ok, true, 'a guest can send one');
  assert.deepStrictEqual(suggestions.at(-1), [{ game: 'phaser-candy-conga', kind: 'idea', message: 'More levels please' }], 'it goes to the feedback table, tagged with the game');
  assert.strictEqual((await b.suggest('bug', 'And another')).ok, false, 'one a minute');
  again(); net = 'offline';
  const off = await b.suggest('bug', 'The pause button sticks');
  assert.ok(off.ok && /online/.test(off.note) && waiting().length === 1, 'offline: it waits on the device, and says so');
  again(); net = 'busy';
  await b.suggest('other', 'Busy minute');
  assert.strictEqual(waiting().length, 2, 'the database busy (its cap): both wait');
  again(); net = 'online';
  await b.suggest('idea', 'Back online');
  assert.deepStrictEqual(suggestions.at(-1).map(r => r.message), ['The pause button sticks', 'Busy minute', 'Back online'], 'the waiting ones go with the next');
  assert.strictEqual(waiting().length, 0, 'and nothing is left waiting');
  again(); net = 'refuse';
  await b.suggest('idea', 'x'.repeat(2000));
  assert.strictEqual(waiting().length, 0, 'one the database refuses is dropped, not retried forever');

  assert.deepStrictEqual(mergeMax({ a: 1, b: true, c: 'x' }, { a: 3, b: false, d: 2 }), { a: 3, b: true, c: 'x', d: 2 }, 'mergeMax keeps the larger number and any true flag');
  console.log('arcade.js: all checks passed');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
