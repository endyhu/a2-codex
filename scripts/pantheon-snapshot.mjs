// Pantheon decorations of the Global client -> src/data/pantheon.json and src/assets/pantheon/<item>.webp
// Data: aion2hub.com's build planner bundle (module "pantheon": slots, deity domains with caps and conversions, items),
// questlog.gg for decorations newer than the planner, aion2hub item pages for "How to Obtain" and the icon (NC's CDN). Re-run after patches: mise exec -- node scripts/pantheon-snapshot.mjs
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const HUB = 'https://aion2hub.com';
const UA = { 'user-agent': 'a2codex-snapshot (cheatsheet site; contact via repo)' };
const root = path.resolve(import.meta.dirname, '..');
const outJson = path.join(root, 'src/data/pantheon.json');
const outImg = path.join(root, 'src/assets/pantheon');

const get = async (url, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return r;
    } catch {}
    await new Promise((r) => setTimeout(r, 800 * 2 ** i));
  }
  throw new Error('failed: ' + url);
};

// 1. The planner bundle holds the Pantheon JSON as a JSON.parse('...') module.
const page = await (await get(`${HUB}/tools/build-calculator`)).text();
const chunks = [...new Set(page.match(/\/_next\/static\/chunks\/[\w.-]+\.js/g))];
let data;
for (const c of chunks) {
  const js = await (await get(HUB + c)).text();
  const m = /\(a,e,t\)=>\{e\.exports=JSON\.parse\('(\{"builtAt":"[^"]*","slots":\{"Large".*?)'\)\}/s.exec(js);
  if (!m) continue;
  data = JSON.parse(m[1].replace(/\\'/g, "'"));
  break;
}
if (!data) throw new Error('Pantheon module not found in the planner bundle');

// 1b. The planner lags behind patches. questlog.gg's item API (Global client data, decoration id and deity points per item) fills in
// decorations added after the planner was built. Older ones the planner leaves out on purpose (no Global source), so they stay out.
const QL = 'https://questlog.gg/aion-2/api/database/trpc/';
const ql = async (proc, input) => (await (await get(QL + proc + '?input=' + encodeURIComponent(JSON.stringify(input)))).json()).result.data;
const qlItems = [];
for (const sub of ['artwork', 'statue', 'colossus']) {
  for (let p = 1; ; p++) {
    const d = await ql('item.list', { language: 'en', page: p, mainCategory: 'pantheon', subCategory: sub, facets: {} });
    if (!d.pageData?.length) break;
    for (const r of d.pageData) if (r.createdAt > data.builtAt) qlItems.push(await ql('item.get', { id: r.id, language: 'en' }));
  }
}
const GRADE = { 11: 'Common', 21: 'Rare', 31: 'Epic', 41: 'Unique', 51: 'Heroic' };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const added = [];
for (const r of qlItems.sort((a, b) => (a.exchangeType === 'exchangeable' ? -1 : 1))) {
  const pts = r.itemStats?.pantheon;
  if (r.decoId == null || !pts || data.items.some((i) => i.decoId === r.decoId)) continue;
  data.items.push({
    decoId: r.decoId, item: Number(r.id), uiType: cap(r.subCategory), grade: GRADE[r.grade], name: r.name.replace(/ \(Bound\)$/, ''),
    race: { light: 'Light', dark: 'Dark' }[r.raceId] ?? 'All', domains: Object.fromEntries(Object.entries(pts).map(([k, v]) => [cap(k), v])),
  });
  added.push(r.name);
}
console.log(`questlog.gg: ${added.length} decorations newer than the planner (${data.builtAt}): ${added.join(', ')}`);

// 2. Item pages: icon and sources.
const text = (h) => h.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, '|').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
const sources = (html) => {
  const at = html.indexOf('How to Obtain');
  if (at < 0) return [];
  const body = html.slice(at, html.indexOf('Item #', at));
  const out = [];
  // Each source group: a coloured label, then <li> rows whose first span is the name and a "Lv N" chip.
  for (const g of body.split('<span class="h-2 w-2 rounded-full"').slice(1)) {
    const kind = text(/uppercase tracking-\[0\.15em\][^>]*>(.*?)<\/span>/s.exec(g)?.[1] ?? '').replace(/\|/g, '').trim();
    const rows = [...g.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map((m) => {
      const t = text(m[1]).split('|').map((s) => s.trim()).filter(Boolean);
      const lv = t.find((s) => /^Lv \d+/.test(s));
      return { name: t[0], lv: lv ? Number(lv.slice(3)) : undefined, extra: t.filter((s) => s !== t[0] && s !== lv && !/^(named|world boss)$/i.test(s)).slice(0, 1) };
    });
    const names = [];
    // "Achievement", "Battle Pass" and "Conversion recipe" are placeholders, the label already says it.
    for (const r of rows) if (!names.some((n) => n.name === r.name) && !/^(Achievement|Battle Pass|Conversion recipe)$/.test(r.name)) names.push({ name: r.name, lv: r.lv });
    out.push({ kind, names: names.slice(0, 3), more: Math.max(0, names.length - 3) });
  }
  return out;
};

fs.mkdirSync(outImg, { recursive: true });
const items = [];
const queue = [...data.items];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let it; (it = queue.shift()); ) {
    const html = await (await get(`${HUB}/database/items/${it.item}`)).text();
    let icon = /og:image" content="([^"]+)"/.exec(html)?.[1];
    // Some new items point at an icon NC's CDN does not serve yet: keep the item, without an icon.
    if (icon) {
      try {
        const buf = Buffer.from(await (await get(icon, 2)).arrayBuffer());
        await sharp(buf).resize(160, 160).webp({ quality: 82 }).toFile(path.join(outImg, `${it.item}.webp`));
      } catch { icon = undefined; console.warn('no icon: ' + it.name); }
    }
    items.push({
      id: it.decoId, item: it.item, type: it.uiType, grade: it.grade, name: it.name.replace(/\\'/g, "'"),
      race: it.race === 'Light' ? 'Elyos' : it.race === 'Dark' ? 'Asmodian' : 'All',
      domains: it.domains, from: sources(html), icon: !!icon,
    });
  }
}));
// Wrathful (Hard mode) artworks point at icons NC's CDN does not serve: reuse the icon of the Unique artwork of the same name
// (confirmed for Urugugu and Vakron Sky Island on metabot.gg).
for (const it of items) {
  if (it.icon || !it.name.startsWith('Artwork: Wrathful ')) continue;
  const base = items.find((b) => b.name === 'Artwork: ' + it.name.slice('Artwork: Wrathful '.length));
  const src = path.join(outImg, `${base?.item}.webp`);
  if (!base?.icon || !fs.existsSync(src)) continue;
  fs.copyFileSync(src, path.join(outImg, `${it.item}.webp`));
  it.icon = true;
}
items.sort((a, b) => a.id - b.id);

fs.writeFileSync(outJson, JSON.stringify({ builtAt: data.builtAt, slots: data.slots, domains: data.domains, items }, null, 1) + '\n');
console.log(`${items.length} items, ${items.filter((i) => i.icon).length} icons, ${items.filter((i) => !i.from.length).length} without a source`);
