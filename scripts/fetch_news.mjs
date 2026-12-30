import fs from 'node:fs';
import path from 'node:path';
import { parseFeed, buildGazetteer, geocode, hash, selectItems, validateNews, newsCatalogEntry } from './lib/news.mjs';
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const data = (k) => read('public/data/' + k + '.json');
function sync(dir, doc, pretty = false) {
  const file = path.join(dir, 'catalog.json'),
    cat = read(file);
  const i = cat.layers.findIndex((l) => l.id === 'news');
  cat.layers[i < 0 ? cat.layers.length : i] = newsCatalogEntry(doc);
  fs.writeFileSync(file, JSON.stringify(cat, null, pretty ? 2 : 0) + (pretty ? '\n' : ''));
}
if (process.argv[2] === '--sync-catalog') {
  const dir = process.argv[3],
    doc = read(path.join(dir, 'news.json'));
  validateNews(doc, data('boundary'));
  sync(dir, doc);
  process.exit();
}
const feeds = {
  'Brookline.News': ['https://brookline.news/feed/', 'https://brookline.news/feed/?paged=2'],
  'Town of Brookline': ['https://www.brooklinema.gov/RSSFeed.aspx?ModID=1&CID=All'],
  'Public Library of Brookline': ['https://www.brooklinelibrary.org/feed/'],
  'Brookline Interactive Group': ['https://brooklineinteractive.org/feed/'],
};
async function load(url) {
  for (let i = 0; i < 2; i++)
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'rss-reader/1.0' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw Error(String(r.status));
      let bytes = 0;
      const chunks = [];
      for await (const chunk of r.body) {
        bytes += chunk.length;
        if (bytes > 2000000) throw Error('Feed too large');
        chunks.push(chunk);
      }
      const xml = Buffer.concat(chunks).toString();
      if (!/<\/rss>/i.test(xml)) throw Error('Incomplete feed');
      return parseFeed(xml);
    } catch (e) {
      if (i) console.warn(url, e.message);
    }
  return null;
}
const file = 'public/data/news.json',
  prev = fs.existsSync(file) ? data('news') : null;
const gaz = buildGazetteer(
  Object.fromEntries(['search', 'roads', 'buildings', 'construction', 'boundary', 'tour'].map((k) => [k, data(k)])),
);
const rows = [];
let success = 0,
  matched = 0,
  skipped = 0;
const results = await Promise.all(Object.values(feeds).map((urls) => Promise.all(urls.map(load))));
for (const [i, source] of Object.keys(feeds).entries()) {
  const pages = results[i];
  if (pages.some(Boolean)) success++;
  for (const item of pages.flat().filter(Boolean)) {
    const { title, url, date } = item;
    const hit = geocode(gaz, { ...item, source });
    if (process.argv.includes('--report'))
      console.log(hit ? [source, title, hit.place, hit.kind, hit.score].join(' | ') : 'Skip ' + title);
    if (!hit) {
      skipped++;
      continue;
    }
    matched++;
    const { score, ...location } = hit;
    rows.push({ id: hash(url), title: title.slice(0, 180), source, url, date, ...location });
  }
  if (pages.includes(null)) rows.push(...(prev?.items ?? []).filter((p) => p.source === source));
}
if (!success) {
  console.warn('No feeds available; retaining snapshot');
  process.exit();
}
const items = selectItems(rows);
console.log({ matched, skipped, published: items.length });
const doc = {
  schema: 1,
  updated: JSON.stringify(items) === JSON.stringify(prev?.items) ? prev.updated : new Date().toISOString(),
  items,
};
validateNews(doc, gaz.boundary);
fs.writeFileSync(file, JSON.stringify(doc));
sync('layers', doc, true);
sync('public/data', doc);
