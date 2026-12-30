import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildGazetteer, geocode, parseFeed, validateNews, newsCatalogEntry, selectItems } from './lib/news.mjs';
const data = (k) => JSON.parse(fs.readFileSync('public/data/' + k + '.json'));
const gaz = buildGazetteer(
  Object.fromEntries(['search', 'roads', 'buildings', 'construction', 'boundary', 'tour'].map((k) => [k, data(k)])),
);
assert.deepEqual(parseFeed(fs.readFileSync('scripts/fixtures/news_fixture.xml', 'utf8')), [
  {
    title: 'Beacon & Harvard Streets !',
    url: 'https://example.org/story',
    date: '2026-02-01',
    description: 'Text &amp; more',
  },
]);
const find = (title, description = '', source = '') => geocode(gaz, { title, description, source });
for (const s of [
  'Harvard researchers',
  'town hall meeting on housing',
  'Town Hall forum',
  'Beacon Street',
  'Assault at BHS',
  'Coolidge Corner, Boston',
])
  assert.equal(find(s), null, s);
for (const text of ['Beacon Street at Harvard Street', 'corner of Beacon & Harvard', 'Beacon and Harvard streets'])
  assert.equal(find(text)?.kind, 'intersection', text);
const p = find('Beacon and Harvard streets');
assert(Math.hypot(p.x - 1575, p.y - 1970) < 40);
assert.equal(find('BHS').ref, find('115 Greenough St').ref);
assert.equal(find('Coolidge Corner', '', 'library').place, 'Coolidge Corner Library');
assert.equal(find('Town Hall with residents'), null);
assert.equal(find('Town Hall and BHS').place, 'Town Hall');
assert.equal(find('Route 9 at Hammond Street').kind, 'intersection');
assert.deepEqual(find('115 Greenough St'), find('115 Greenough Street'));
assert.match(find('115 Greenough St').ref, /^bldg-/);
const home = find('1880 Beacon St');
assert.equal(home.kind, 'street');
assert.equal(home.ref, null);
assert.equal(home.place, 'Beacon Street');
for (const alias of gaz.aliases) assert.equal(find(alias === 'town hall' ? 'Town Hall' : alias)?.score, 90, alias);
assert.equal(find('Putterham', '', 'library').place, 'Putterham Library');
assert.equal(find('Update', 'Town Hall and BHS'), null);
const doc = data('news');
validateNews(doc, gaz.boundary);
assert(fs.statSync('public/data/news.json').size < 30000);
assert.throws(() => validateNews({ ...doc, extra: true }, gaz.boundary));
if (doc.items.length)
  assert.throws(() => validateNews({ ...doc, items: [{ ...doc.items[0], description: 'synthetic' }] }, gaz.boundary));
assert.deepEqual(
  JSON.parse(fs.readFileSync('layers/catalog.json')).layers.find((l) => l.id === 'news'),
  newsCatalogEntry(doc),
);
assert.deepEqual(
  data('catalog').layers.find((l) => l.id === 'news'),
  newsCatalogEntry(doc),
);
assert.equal(
  selectItems(
    [
      { title: 'test', date: '2026-01-01', url: 'a' },
      { title: 'test', date: '2026-01-02', url: 'b' },
    ],
    new Date('2026-01-05'),
  )[0].url,
  'a',
);
console.log('News checks passed,', doc.items.length, 'stories');
