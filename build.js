// Builds the website into dist/. No dependencies.
//   node build.js            build from videos.json
//   node build.js --fetch    first ask YouTube for new uploads and update videos.json
//   --feed=<file>            use a saved feed instead of YouTube (for testing)
const fs = require('fs'), path = require('path');
const root = __dirname, top = path.join(root, 'dist');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
// The site lives in its own folder (domain/cartoon), so sister channels can get theirs beside it.
const dist = path.join(top, cfg.path);
const dbFile = path.join(root, 'videos.json');
const sisterFile = path.join(root, 'sisters.json');
const args = process.argv.slice(2);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = s => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }[e]));

function parseFeed(xml) {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => ({
    id: (e.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/) || [])[1],
    title: unesc((e.match(/<title>([\s\S]*?)<\/title>/) || [, ''])[1].trim()),
    published: new Date((e.match(/<published>(.*?)<\/published>/) || [])[1] || NaN),
    views: +((e.match(/<media:statistics views="(\d+)"/) || [])[1] || 0),
    short: /<link rel="alternate" href="[^"]*\/shorts\//.test(e),
  })).filter(v => v.id && v.title && !isNaN(v.published) && !v.short)
    .map(({ short, ...v }) => ({ ...v, published: v.published.toISOString() }));
}

async function getFeed(channelId = cfg.channelId) {
  const local = args.find(a => a.startsWith('--feed='));
  if (local) return parseFeed(fs.readFileSync(local.slice(7), 'utf8'));
  // UULF = long videos only, without Shorts. The normal channel feed is the fallback.
  const urls = ['playlist_id=UULF' + channelId.slice(2), 'channel_id=' + channelId];
  for (let attempt = 0; attempt < 3; attempt++) for (const q of urls) {
    try {
      const r = await fetch('https://www.youtube.com/feeds/videos.xml?' + q, { signal: AbortSignal.timeout(20000) });
      const list = r.ok ? parseFeed(await r.text()) : [];
      if (list.length) return list;
      console.log('YouTube answered', r.status, 'for', q);
    } catch (e) { console.log('YouTube did not answer:', e.message); }
    await new Promise(r => setTimeout(r, 3000));
  }
  return [];
}

function merge(db, feed) {
  if (!feed.length) return db; // no answer: keep everything as it was
  const inFeed = new Set(feed.map(v => v.id));
  const oldest = feed.map(v => v.published).sort()[0];
  const map = new Map(db
    // newer than the oldest video in the feed, but missing from it = taken off YouTube
    .filter(v => inFeed.has(v.id) || v.published < oldest).map(v => [v.id, v]));
  for (const v of feed) map.set(v.id, { ...v, views: Math.max(v.views, map.get(v.id)?.views || 0) });
  return [...map.values()].sort((a, b) => (a.published < b.published ? 1 : -1));
}

async function thumb(v) {
  const dir = path.join(dist, 'thumbs');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['maxresdefault', 'hqdefault']) {
    try {
      const r = await fetch(`https://i.ytimg.com/vi/${v.id}/${name}.jpg`, { signal: AbortSignal.timeout(20000) });
      if (!r.ok) continue;
      fs.writeFileSync(path.join(dir, v.id + '.jpg'), Buffer.from(await r.arrayBuffer()));
      return `thumbs/${v.id}.jpg`;
    } catch { }
  }
  return `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
}

const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const watch = v => `https://www.youtube.com/watch?v=${v.id}`;
const topicsOf = v => cfg.topics.filter(t => new RegExp(t.match, 'i').test(v.title)).map(t => t.name);
const play = '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg></span>';

const card = (v, img, cls = 'card reveal', h = 'h3', eager = false) => `<article class="${cls}" data-topics="${esc(topicsOf(v).join('|'))}">
<a href="${watch(v)}" data-video="${v.id}"><span class="thumb"><img src="${esc(img)}" width="1280" height="720" alt=""${eager ? ' fetchpriority="high"' : ' loading="lazy"'}>${play}</span>
<span class="copy"><${h} class="title">${esc(v.title)}</${h}><time datetime="${v.published.slice(0, 10)}">${day(v.published)}</time></span></a></article>`;

(async () => {
  let db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  let changed = false;
  let sisters = fs.existsSync(sisterFile) ? JSON.parse(fs.readFileSync(sisterFile, 'utf8')) : {};
  if (args.includes('--fetch') || args.some(a => a.startsWith('--feed='))) {
    const key = l => JSON.stringify(l.map(v => [v.id, v.title]));
    const next = merge(db, await getFeed());
    changed = key(next) !== key(db);
    // View counts alone are not worth a new version, except in the daily full run.
    if (changed || args.includes('--full')) fs.writeFileSync(dbFile, JSON.stringify(next, null, 2) + '\n');
    db = next;
    if (args.includes('--fetch')) for (const c of cfg.sisterChannels) {
      const v = (await getFeed(c.channelId))[0];
      if (v && (v.id !== sisters[c.channelId]?.id || v.title !== sisters[c.channelId]?.title)) {
        sisters[c.channelId] = { id: v.id, title: v.title, published: v.published };
        changed = true;
        fs.writeFileSync(sisterFile, JSON.stringify(sisters, null, 2) + '\n');
      }
    }
    console.log(changed ? 'New or changed videos found.' : 'Nothing new.', 'Newest:', db[0].title);
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  if (args.includes('--check-only')) return;

  fs.rmSync(top, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'assets'), path.join(dist, 'assets'), { recursive: true });
  for (const f of ['style.css', 'main.js']) fs.copyFileSync(path.join(root, 'src', f), path.join(dist, f));
  const imgs = new Map(await Promise.all(db.map(async v => [v.id, await thumb(v)])));

  const [latest, ...others] = db;
  const popular = others.reduce((a, b) => (b.views > a.views ? b : a));
  const topics = cfg.topics.filter(t => others.filter(v => topicsOf(v).includes(t.name)).length > 1);
  const channel = 'https://www.youtube.com/channel/' + cfg.channelId;
  const site = cfg.siteUrl.replace(/\/$/, '');
  const fill = {
    HEAD: site ? `<link rel="canonical" href="${site}/"><meta property="og:url" content="${site}/"><meta property="og:image" content="${site}/assets/og.jpg"><meta name="twitter:card" content="summary_large_image">` : '',
    TAGLINE: esc(cfg.tagline), CHANNEL: channel, SUBSCRIBE: channel + '?sub_confirmation=1',
    HANDLE: esc(cfg.handle), SPOTIFY: esc(cfg.spotify), KEY: esc(cfg.contactKey),
    LATEST: card(latest, imgs.get(latest.id), 'feature', 'h2', true),
    GRID: others.map(v => card(v, imgs.get(v.id))).join('\n'),
    POPULAR: card(popular, imgs.get(popular.id), 'feature popular-card reveal'),
    TOPICS: topics.map(t => `<button type="button" aria-pressed="false" data-topic="${esc(t.name)}">${esc(t.name)}</button>`).join(''),
    SISTERS: cfg.sisterChannels.map(s => {
      const inner = `<strong>${esc(s.name)}</strong><span>${esc(s.about)}</span>`;
      return `<li>${s.url ? `<a href="${esc(s.url)}">${inner}</a>` : `<div>${inner}</div>`}</li>`;
    }).join(''),
  };
  // Styles and scripts get a version in their address, so browsers never mix an old one with a new page.
  const version = f => require('crypto').createHash('md5').update(fs.readFileSync(path.join(root, 'src', f))).digest('hex').slice(0, 8);
  const page = f => fs.readFileSync(path.join(root, 'src', f), 'utf8').replace(/\{\{(\w+)\}\}/g, (m, k) => fill[k] ?? m)
    .replace(/(href|src)="(style\.css|main\.js|front\.css|front\.js)"/g, (m, a, name) => `${a}="${name}?v=${version(name)}"`);
  fill.CONTACT = cfg.contactKey ? page('contact.html') : ''; // no key = no form
  fill.EMAIL = esc(cfg.company.email); fill.COMPANY = esc(cfg.company.name);
  const html = page('index.html');
  fs.writeFileSync(path.join(dist, 'index.html'), html);
  // The front page of the domain: every channel with its newest video.
  const doors = [{ name: 'The Cartoon Department', about: 'SpongeBob SquarePants', url: cfg.path + '/', color: cfg.color, v: latest },
    ...cfg.sisterChannels.map(c => ({ ...c, v: sisters[c.channelId] }))];
  for (const d of doors) if (d.v) d.img = await thumb(d.v);
  fill.COMPANYURL = esc(cfg.company.url);
  const slug = d => d.name.toLowerCase().replace(/^the /, '').replace(/[^a-z]+/g, '-');
  const img = d => (d.img.startsWith('http') ? d.img : cfg.path + '/' + d.img);
  fill.NAV = doors.map(d => `<a href="#${slug(d)}">${esc(d.name.replace(/^The | Department$/g, ''))}</a>`).join('');
  // Back to front: the first channel lies on top.
  const spots = [{ x: '25%', y: '43%', z: 110 }, { x: '2%', y: '22%', z: 50 }, { x: '22%', y: '0%', z: 0 }];
  fill.PILE = doors.slice(0, 3).map((d, i) => d.v ? `<a class="slab${i ? '' : ' dark'}" href="${esc(d.url)}" style="--c:${d.color};--x:${spots[i].x};--y:${spots[i].y};--z:${spots[i].z}px;--w:${(2 - i) * 0.14}s"><b class="face"><span>${esc(d.name)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg></span><img src="${img(d)}" width="1280" height="720" alt=""></b></a>` : '').reverse().join('\n');
  fill.DOORS = doors.map(d => `<section class="door" id="${slug(d)}" style="--c:${d.color}"><div class="wrap">
<div class="intro"><h2><a href="${esc(d.url)}">${esc(d.name)}</a></h2><p>${esc(d.about)}</p><a class="button" href="${esc(d.url)}">${d.url.startsWith('http') ? 'Visit on YouTube' : 'Visit the site'}</a></div>
${d.v ? `<a class="new" href="${watch(d.v)}"><span class="thumb"><img src="${img(d)}" width="1280" height="720" alt="">${play}</span><span class="newest">Latest video</span><strong>${esc(d.v.title)}</strong></a>` : ''}
</div></section>`).join('\n');
  fs.writeFileSync(path.join(top, 'index.html'), page('front.html'));
  for (const f of ['front.css', 'front.js']) fs.copyFileSync(path.join(root, 'src', f), path.join(top, f));
  console.log('Built', db.length, 'videos into', path.relative(root, dist) + '/');
})();
