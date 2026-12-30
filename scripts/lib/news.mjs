const entities = {
  copy: '©',
  reg: '®',
  trade: '™',
  eacute: 'é',
  Eacute: 'É',
  ouml: 'ö',
  auml: 'ä',
  uuml: 'ü',
  ntilde: 'ñ',
  aacute: 'á',
  ccedil: 'ç',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  bull: '•',
};
function clean(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (raw, k) => {
      if (k[0] !== '#') return entities[k] ?? raw;
      const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1));
      return n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
export function canonical(link) {
  const u = new URL(link);
  if (u.protocol !== 'https:' || u.username || u.password) throw Error('Invalid link');
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$)/i.test(k)) u.searchParams.delete(k);
  return u.href;
}
export function hash(s) {
  let h = 2166136261;
  for (const b of new TextEncoder().encode(s)) h = Math.imul(h ^ b, 16777619);
  return 'n-' + (h >>> 0).toString(16).padStart(8, '0');
}
const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
export function parseFeed(xml) {
  const rows = [];
  for (const [, block] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const field = (k) => clean(block.match(new RegExp('<' + k + '\\b[^>]*>([\\s\\S]*?)</' + k + '>', 'i'))?.[1] ?? '');
    try {
      const title = field('title'),
        url = canonical(field('link') || (!/<guid[^>]*isPermaLink=["']false/i.test(block) && field('guid')));
      const date = eastern.format(new Date(field('pubDate')));
      if (title) rows.push({ title, url, date, description: field('description') });
    } catch {
      /* Ignore malformed entries independently. */
    }
  }
  return rows;
}
const suffix = {
  st: 'street',
  streets: 'street',
  ave: 'avenue',
  rd: 'road',
  pkwy: 'parkway',
  pky: 'parkway',
  sq: 'square',
};
const norm = (s) =>
  s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b\w+\b/g, (w) => suffix[w] ?? w);
const generic = new Set(
  'brookline town park street hall school library village square hill reservoir center main high station pond field harvard washington beacon boylston lincoln lawrence pierce baker coolidge the of and avenue road parkway'.split(
    ' ',
  ),
);
const other = /^(boston|cambridge|newton|allston|brighton|jamaica plain|roxbury|somerville)\b/;
export const sensitive =
  /\b(deaths?|dead|died|dies|obituar\w*|assault\w*|shooting\w*|shot|stabb\w*|sexual\w*|rape\w*|suicid\w*|missing (?:person|people|child|teen|man|woman|boy|girl|senior|resident|student|adult)\w*|reported missing|sex (?:offen|crime|abuse)\w*|passes away|passed away|killed|murder\w*|fatal\w*)\b/i;
function nearest(lines, x, y) {
  let d = Infinity,
    p;
  for (const [a, b, c, e] of lines) {
    const u = c - a,
      v = e - b,
      t = Math.max(0, Math.min(1, ((x - a) * u + (y - b) * v) / (u * u + v * v || 1)));
    const X = a + t * u,
      Y = b + t * v,
      r = Math.hypot(x - X, y - Y);
    if (r < d) {
      d = r;
      p = { x: X, y: Y, d };
    }
  }
  return p;
}
function segments(c) {
  const out = [];
  for (let i = 2; i < c.length; i += 2) out.push(c.slice(i - 2, i + 2));
  return out;
}
export function inTown({ rings }, x, y) {
  return rings.some((r) => {
    let inside = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
      if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i])
        inside = !inside;
    return inside || nearest(segments([...r, ...r.slice(0, 2)]), x, y)?.d <= 50;
  });
}
function crossing(a, b) {
  let best;
  for (const [x, y, X, Y] of a)
    for (const [u, v, U, V] of b) {
      const dx = X - x,
        dy = Y - y,
        du = U - u,
        dv = V - v,
        D = dx * dv - dy * du;
      const t = ((u - x) * dv - (v - y) * du) / D,
        s = ((u - x) * dy - (v - y) * dx) / D;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) return { x: x + t * dx, y: y + t * dy };
      for (const [i, j, line] of [
        [x, y, [u, v, U, V]],
        [X, Y, [u, v, U, V]],
        [u, v, [x, y, X, Y]],
        [U, V, [x, y, X, Y]],
      ]) {
        const p = nearest([line], i, j);
        if (p.d <= 25 && (!best || p.d < best.d)) best = { x: (i + p.x) / 2, y: (j + p.y) / 2, d: p.d };
      }
    }
  return best;
}
export function buildGazetteer({ search, roads, buildings, boundary, tour, construction }) {
  const names = new Map(),
    streets = new Map(),
    byId = new Map(buildings.features.map((b) => [b.id, b]));
  for (const r of roads.features)
    if (r.kind === 'road' && r.name) {
      const k = norm(r.name),
        line = streets.get(k) ?? { name: r.name, lines: [], length: 0 };
      for (const seg of segments(r.c)) {
        line.lines.push(seg);
        line.length += Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
      }
      streets.set(k, line);
    }
  for (const [place, type, x, y, ref] of search) {
    const k = norm(place);
    if (type === 'building' && byId.get(ref)?.nameSource === 'mhc' && /house|residence|garage/i.test(place)) continue;
    if (ref?.startsWith('mhc-') || generic.has(k) || !k) continue;
    let score = { building: 85, landmark: 85, address: 100, street: 55, neighborhood: 60, transit: 65, place: 85 }[
      type
    ];
    if (!score || (type === 'place' && k.split(' ').filter((w) => !generic.has(w)).length < 2)) continue;
    if (
      type === 'street' &&
      (!(streets.get(k)?.length <= 1200) || /^(beacon|harvard|washington|boylston) street$/.test(k))
    )
      continue;
    const prev = names.get(k);
    if (
      prev &&
      (prev.score > score || (prev.score === score && (prev.ref?.startsWith('bldg-') || !ref?.startsWith('bldg-'))))
    )
      continue;
    const b = byId.get(ref);
    let hit = {
      place,
      kind: score === 85 ? 'landmark' : type,
      x: b?.c[0] ?? x,
      y: b?.c[1] ?? y,
      ref: ref ?? null,
      score,
      business: type === 'place',
    };
    if (
      type === 'address' &&
      !(
        b &&
        ((b.name && b.nameSource !== 'mhc') ||
          /commercial|civic|school|worship|municipal|public|church|educational/i.test(b.use))
      )
    ) {
      const road = streets.get(k.replace(/^\d+\w* /, '')),
        p = road && nearest(road.lines, x, y);
      if (!p) continue;
      hit = { place: road.name, kind: 'street', x: p.x, y: p.y, ref: null, score };
    }
    names.set(k, hit);
  }
  for (const a of tour)
    if (a.anchoredTo && !a.anchoredTo.startsWith('mhc-') && !generic.has(norm(a.title)) && !names.has(norm(a.title)))
      names.set(norm(a.title), { place: a.title, kind: 'landmark', ref: a.anchoredTo, x: a.x, y: a.y, score: 85 });
  const site = construction.sites.find((s) => s.id === 'cons-pierce-school');
  names.set('pierce school', {
    place: 'Pierce School',
    kind: 'landmark',
    x: site.x,
    y: site.y,
    ref: site.id,
    score: 90,
  });
  const aliases = ['pierce school'];
  for (const [alias, target] of Object.entries({
    'town hall': 'town hall',
    'ridley school|frr': 'ridley school',
    'hayes school': 'hayes school',
    bhs: 'brookline high school',
    'senior center': 'senior center',
    'main library|brookline village library': 'the public library of brookline',
    'coolidge corner library': 'coolidge corner library',
    'putterham library': 'putterham library',
    'kirrane aquatics': 'kirrane aquatics center',
    'kirrane rink': 'kirrane skating rink',
    'larz anderson': 'larz anderson park',
    'amory park': 'amory playground',
    'cypress playground': 'cypress street playground',
    ...Object.fromEntries(
      ['driscoll', 'lawrence', 'lincoln', 'runkle', 'baker'].map((n) => [n + ' school', n + ' school']),
    ),
  })) {
    const full = [...names.keys()].find((k) => k.endsWith(' ' + target) && names.get(k).kind === 'landmark');
    const hit = names.get(
      /^(ridley|hayes|kirrane|driscoll|lawrence|lincoln|runkle|baker)/.test(target) ? full : target,
    );
    if (!hit) throw Error('Missing alias ' + alias);
    for (const key of alias.split('|')) {
      names.set(key, { ...hit, score: 90 });
      aliases.push(key);
    }
  }
  return { names, streets, boundary, aliases };
}
export function geocode({ names, streets, boundary }, { title, description = '', source }) {
  // Reader replies often quote another story, and event listings can identify individuals.
  if (/^re:/i.test(title) || sensitive.test(title)) return null;
  const presenter = title.match(/^([A-Z][a-z]+ [A-Z][a-z]+) (?:at|presents|speaks|performs|exhibits)\b/);
  if (presenter && !names.has(norm(presenter[1])) && !streets.has(norm(presenter[1]))) return null;
  const hits = [];
  for (const [raw, penalty] of [
    [title, 0],
    [description, 10],
  ]) {
    const words = norm(raw).split(' ');
    const road = (k) => streets.get(k === 'route 9' ? 'boylston street' : k);
    for (let i = 0; i < words.length; i++) {
      for (let j = Math.min(words.length, i + 12); j > i; j--) {
        const k = words.slice(i, j).join(' '),
          rest = words.slice(j, j + 3).join(' ');
        if (other.test(rest)) continue;
        let h = names.get(k);
        if (/library/i.test(source) && ['coolidge corner', 'putterham'].includes(k)) h = names.get(k + ' library');
        if (
          h &&
          !(h.business && penalty) &&
          (!k.endsWith('town hall') || (/\bTown Hall\b/.test(raw) && !/^(meeting|forum|with|on|about)\b/.test(rest)))
        ) {
          hits.push({ ...h, score: h.score - penalty, i, penalty });
          break;
        }
      }
      for (let m = i + 1; m < Math.min(i + 6, words.length); m++)
        if (['and', 'at'].includes(words[m])) {
          const left = words.slice(i, m).join(' ');
          for (let j = Math.min(m + 7, words.length); j > m + 1; j--) {
            const right = words.slice(m + 1, j).join(' ');
            const b = road(right) ?? road(right + ' ' + words[m - 1]) ?? road(right + ' street');
            const a = road(left) ?? road(left + ' ' + words[j - 1]) ?? road(left + ' street');
            if (!a || !b || a === b || other.test(words.slice(j, j + 2).join(' '))) continue;
            const p = crossing(a.lines, b.lines);
            if (p)
              hits.push({
                ...p,
                place: a.name + ' & ' + b.name,
                kind: 'intersection',
                ref: null,
                score: 95 - penalty,
                i,
                penalty,
              });
            break;
          }
        }
    }
  }
  const valid = hits
    .filter((h) => h.score >= 50 && inTown(boundary, h.x, h.y))
    .sort((a, b) => b.score - a.score || a.penalty - b.penalty || a.i - b.i);
  const h = valid[0];
  if (!h || (h.penalty && valid.some((p) => p.score === h.score && Math.hypot(p.x - h.x, p.y - h.y) > 250)))
    return null;
  let place = h.place;
  if (place === 'Public Health' && h.ref?.startsWith('bldg-')) place = 'Brookline Public Health Building';
  // The public project title supplies the number. Keep the generalized street point.
  if (place === 'Boylston Street' && names.has('1280 boylston street') && /\b1280 boylston\b/.test(norm(title)))
    place = '1280 Boylston Street';
  return { place, kind: h.kind, ref: h.ref, x: +h.x.toFixed(1), y: +h.y.toFixed(1), score: h.score };
}
export function selectItems(rows, now = new Date()) {
  const pick = (days) => {
    const since = eastern.format(new Date(+now - days * 86400000)),
      out = [],
      sets = [];
    for (const item of rows.slice().sort((a, b) => a.date.localeCompare(b.date))) {
      if (item.date < since || item.date > eastern.format(now) || out.some((p) => p.url === item.url)) continue;
      const set = new Set(norm(item.title).split(' '));
      if (sets.some((s) => [...s].filter((w) => set.has(w)).length >= 0.8 * new Set([...s, ...set]).size)) continue;
      sets.push(set);
      out.push(item);
    }
    const result = [];
    for (const item of out.reverse()) {
      if (
        result.filter((p) => p.place === item.place).length < 2 &&
        result.filter((p) => p.source === item.source).length < 10
      )
        result.push(item);
      if (result.length === 24) break;
    }
    return result;
  };
  const recent = pick(45);
  return recent.length < 6 ? pick(90) : recent;
}
export function newsCatalogEntry(doc) {
  return {
    id: 'news',
    title: 'News Owl',
    source: 'Brookline.News, Town of Brookline, Public Library of Brookline, Brookline Interactive Group',
    sourceUrl: 'https://brookline.news/feed/',
    license: 'Headlines remain the property of their publishers; linked, not relicensed',
    snapshot: doc.updated.slice(0, 10),
    featureCount: doc.items.length,
    provenance: 'Headlines and links from publisher feeds; locations estimated by place-name matching',
    gaps: 'Only stories naming a recognisable Brookline place appear. The owl, its perch and its route are illustrative.',
  };
}
export function validateNews(doc, boundary) {
  const keys = (o, s) => Object.keys(o).sort().join(' ') === s;
  if (
    !keys(doc, 'items schema updated') ||
    doc.schema !== 1 ||
    !Number.isFinite(Date.parse(doc.updated)) ||
    !Array.isArray(doc.items) ||
    doc.items.length > 24 ||
    Buffer.byteLength(JSON.stringify(doc)) >= 30000
  )
    throw Error('Invalid news snapshot');
  const ids = new Set();
  if (typeof doc.updated !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(doc.updated)) throw Error('Invalid update time');
  for (const p of doc.items) {
    if (
      doc.items.filter((q) => q.source === p.source).length > 10 ||
      doc.items.filter((q) => q.place === p.place).length > 2
    )
      throw Error('Story cap exceeded');
    if (
      !keys(p, 'date id kind place ref source title url x y') ||
      !['title', 'source', 'place', 'url', 'date'].every((k) => typeof p[k] === 'string' && p[k].trim()) ||
      p.title.length > 180 ||
      sensitive.test(p.title) ||
      p.id !== hash(canonical(p.url)) ||
      canonical(p.url) !== p.url ||
      ids.has(p.id) ||
      !/^\d{4}-\d\d-\d\d$/.test(p.date) ||
      new Date(p.date).toISOString().slice(0, 10) !== p.date ||
      !['address', 'intersection', 'landmark', 'transit', 'neighborhood', 'street'].includes(p.kind) ||
      !(p.ref === null || typeof p.ref === 'string') ||
      ![p.x, p.y].every(Number.isFinite) ||
      !inTown(boundary, p.x, p.y)
    )
      throw Error('Invalid story ' + p.id);
    ids.add(p.id);
  }
  return true;
}
