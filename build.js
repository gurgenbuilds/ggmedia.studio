// Builds the website into dist/. No dependencies.
//   node build.js            build from the video lists in data/
//   node build.js --fetch    first ask YouTube for new uploads of every channel and update data/
//   --check-only             only update data/ (used by the workflow to see if anything changed)
//   --full                   also save new view counts (once a day)
//   --feed=<file>            use a saved feed instead of YouTube for every channel (for testing)
//
// Every channel in site.config.json gets its own page at domain/<path>/, the domain itself gets the front page.
// A channel's look comes from src/channels/<path>/: hero.html (top banner), about-logo.html and theme.css (colours).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = __dirname, top = path.join(root, 'dist');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'site.config.json'), 'utf8'));
const args = process.argv.slice(2);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = s => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }[e]));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const dataFile = c => path.join(root, 'data', c.path + '.json');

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

async function getFeed(channelId) {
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

// Downloads a file into dist; if that fails, the page uses the original address instead.
async function download(url, file) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw 0;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    return true;
  } catch { return false; }
}

async function thumb(c, v) {
  const rel = `thumbs/${v.id}.jpg`;
  for (const name of ['maxresdefault', 'hqdefault'])
    if (await download(`https://i.ytimg.com/vi/${v.id}/${name}.jpg`, path.join(top, c.path, rel))) return rel;
  return `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`;
}

const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const watch = v => `https://www.youtube.com/watch?v=${v.id}`;
const play = '<span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg></span>';
const channelUrl = c => 'https://www.youtube.com/channel/' + c.channelId;
const subscribeUrl = c => channelUrl(c) + '?sub_confirmation=1';
const hash = text => crypto.createHash('md5').update(text).digest('hex').slice(0, 8);

(async () => {
  const lists = new Map(cfg.channels.map(c => [c.path, fs.existsSync(dataFile(c)) ? JSON.parse(fs.readFileSync(dataFile(c), 'utf8')) : []]));
  let changed = false;
  if (args.includes('--fetch') || args.some(a => a.startsWith('--feed='))) {
    const key = l => JSON.stringify(l.map(v => [v.id, v.title]));
    for (const c of cfg.channels) {
      const db = lists.get(c.path), next = merge(db, await getFeed(c.channelId));
      const mine = key(next) !== key(db);
      // View counts alone are not worth a new version, except in the daily full run.
      if (mine || args.includes('--full')) fs.writeFileSync(dataFile(c), JSON.stringify(next, null, 2) + '\n');
      lists.set(c.path, next);
      changed ||= mine;
      console.log(c.name + ':', mine ? 'new or changed videos.' : 'nothing new.', next[0] ? 'Newest: ' + next[0].title : '');
    }
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  if (args.includes('--check-only')) return;

  fs.rmSync(top, { recursive: true, force: true });
  const site = cfg.siteUrl.replace(/\/$/, '');
  const newest = new Map(); // per channel: its latest video and that video's picture, for the front page

  for (const c of cfg.channels) {
    const db = lists.get(c.path);
    if (!db.length) { console.log('No videos yet for', c.name); continue; }
    const out = path.join(top, c.path), own = path.join(root, 'src', 'channels', c.path);
    // Fonts are shared; the Cartoon page also has its own drawn assets.
    fs.cpSync(path.join(root, 'assets', 'fonts'), path.join(out, 'assets', 'fonts'), { recursive: true });
    if (c.assets) fs.cpSync(path.join(root, c.assets), path.join(out, 'assets'), { recursive: true });
    // Banner and logo straight from the YouTube channel, saved with the site.
    const img = {};
    if (c.images) {
      const get = async (url, file) => (await download(url, path.join(out, 'assets', file))) ? 'assets/' + file : url;
      img.banner = await get(c.images.banner.replace('{w}', 2560), 'banner.jpg');
      img.bannerSmall = await get(c.images.banner.replace('{w}', 1280), 'banner-small.jpg');
      img.logo = await get(c.images.logo.replace('{s}', 512), 'logo.jpg');
      img.icon = await get(c.images.logo.replace('{s}', 96), 'logo-96.jpg');
      img.icon180 = await get(c.images.logo.replace('{s}', 180), 'logo-180.jpg');
    }
    const css = read('src/style.css') + '\n' + read(`src/channels/${c.path}/theme.css`), js = read('src/main.js');
    fs.writeFileSync(path.join(out, 'style.css'), css);
    fs.writeFileSync(path.join(out, 'main.js'), js);
    const imgs = new Map(await Promise.all(db.map(async v => [v.id, await thumb(c, v)])));

    const topicsOf = v => c.topics.filter(t => new RegExp(t.match, 'i').test(v.title)).map(t => t.name);
    const card = (v, cls = 'card reveal', h = 'h3', eager = false) => `<article class="${cls}" data-topics="${esc(topicsOf(v).join('|'))}">
<a href="${watch(v)}" data-video="${v.id}"><span class="thumb"><img src="${esc(imgs.get(v.id))}" width="1280" height="720" alt=""${eager ? ' fetchpriority="high"' : ' loading="lazy"'}>${play}</span>
<span class="copy"><${h} class="title">${esc(v.title)}</${h}><time datetime="${v.published.slice(0, 10)}">${day(v.published)}</time></span></a></article>`;

    const [latest, ...others] = db;
    const popular = others.length ? others.reduce((a, b) => (b.views > a.views ? b : a)) : latest;
    const topics = c.topics.filter(t => others.filter(v => topicsOf(v).includes(t.name)).length > 1);
    const pageUrl = `${site}/${c.path}`;
    const fill = {
      NAME: esc(c.name), NAMEBR: esc(c.name).replace(/ (?=\S+$)/, '<br>'), COLOR: esc(c.color),
      HEAD: `<link rel="canonical" href="${pageUrl}/"><meta property="og:url" content="${pageUrl}/"><meta property="og:image" content="${pageUrl}/assets/${c.images ? 'banner.jpg' : 'og.jpg'}"><meta name="twitter:card" content="summary_large_image">`,
      ICON: esc(img.icon || 'assets/logo-96.png'), ICON180: esc(img.icon180 || 'assets/logo-180.png'),
      IDENTITY: c.images ? `<img class="round" src="${esc(img.icon)}" width="48" height="48" alt="">` : '<img src="assets/logo-96.png" width="48" height="48" alt="">',
      BANNER: esc(img.banner || ''), BANNERSMALL: esc(img.bannerSmall || ''), LOGO: esc(img.logo || ''),
      TAGLINE: esc(c.tagline), NOTICE: esc(c.notice), CHANNEL: channelUrl(c), SUBSCRIBE: subscribeUrl(c),
      HANDLE: esc(c.handle), SPOTIFY: esc(c.spotify), KEY: esc(cfg.contactKey),
      LATEST: card(latest, 'feature', 'h2', true),
      GRID: others.map(v => card(v)).join('\n'),
      POPULAR: card(popular, 'feature popular-card reveal'),
      TOPICS: topics.map(t => `<button type="button" aria-pressed="false" data-topic="${esc(t.name)}">${esc(t.name)}</button>`).join(''),
      SISTERS: cfg.channels.filter(s => s !== c).map(s => `<li><a href="../${s.path}/"><strong>${esc(s.name)}</strong><span>${esc(s.about)}</span></a></li>`).join(''),
      EMAIL: esc(cfg.company.email), COMPANY: esc(cfg.company.name),
    };
    const fillIn = text => text.replace(/\{\{(\w+)\}\}/g, (m, k) => fill[k] ?? m);
    fill.HERO = fillIn(fs.readFileSync(path.join(own, 'hero.html'), 'utf8'));
    fill.ABOUTLOGO = fillIn(fs.readFileSync(path.join(own, 'about-logo.html'), 'utf8'));
    fill.CONTACT = cfg.contactKey ? fillIn(read('src/contact.html')) : ''; // no key = no form
    // Styles and scripts get a version in their address, so browsers never mix an old one with a new page.
    const html = fillIn(read('src/channel.html')).replace('href="style.css"', `href="style.css?v=${hash(css)}"`).replace('src="main.js"', `src="main.js?v=${hash(js)}"`);
    fs.writeFileSync(path.join(out, 'index.html'), html);
    newest.set(c.path, { v: latest, img: imgs.get(latest.id).startsWith('http') ? imgs.get(latest.id) : `${c.path}/${imgs.get(latest.id)}` });
    console.log('Built', db.length, 'videos into', path.relative(root, out) + '/');
  }

  // The front page of the domain: every channel with its newest video and three buttons.
  const doors = cfg.channels.filter(c => newest.has(c.path)).map(c => ({ ...c, ...newest.get(c.path) }));
  const slug = d => d.path;
  const fronts = { css: read('src/front.css'), js: read('src/front.js') };
  const fill = {
    COMPANYURL: esc(site), EMAIL: esc(cfg.company.email),
    NAV: doors.map(d => `<a href="#${slug(d)}">${esc(d.name.replace(/^The | Department$/g, ''))}</a>`).join(''),
  };
  // Back to front: the first channel lies on top.
  const spots = [{ x: '25%', y: '43%', z: 110 }, { x: '2%', y: '22%', z: 50 }, { x: '22%', y: '0%', z: 0 }];
  fill.PILE = doors.slice(0, 3).map((d, i) => `<a class="slab" href="${d.path}/" style="--c:${d.color};--t:${d.doorText};--x:${spots[i].x};--y:${spots[i].y};--z:${spots[i].z}px;--w:${(2 - i) * 0.14}s"><b class="face"><span>${esc(d.name)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg></span><img src="${esc(d.img)}" width="1280" height="720" alt=""></b></a>`).reverse().join('\n');
  const spotify = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21Zm4.8 15.2a.7.7 0 0 1-1 .2c-2.6-1.6-5.9-2-9.8-1.1a.7.7 0 1 1-.3-1.4c4.3-1 7.9-.6 10.9 1.3.3.2.4.7.2 1Zm1.3-3a.9.9 0 0 1-1.2.3c-3-1.8-7.5-2.4-11-1.3a.9.9 0 0 1-.5-1.7c4-1.2 9-.6 12.4 1.5.4.3.5.8.3 1.2Zm.1-3.1C14.6 8.5 8.7 8.3 5.2 9.3a1 1 0 1 1-.6-2c4-1.2 10.5-1 14.6 1.5a1 1 0 0 1-1 1.8Z"/></svg>';
  fill.DOORS = doors.map(d => `<section class="door" id="${slug(d)}" style="--c:${d.color};--t:${d.doorText}"><div class="wrap">
<div class="intro"><h2><a href="${d.path}/">${esc(d.name)}</a></h2><p>${esc(d.about)}</p>
<div class="actions"><a class="button" href="${d.path}/">Visit page</a><a class="button red" href="${subscribeUrl(d)}">Subscribe</a><a class="button spotify" href="${esc(d.spotify)}">${spotify}Spotify</a></div></div>
<a class="new" href="${watch(d.v)}"><span class="thumb"><img src="${esc(d.img)}" width="1280" height="720" alt="">${play}</span><span class="newest">Latest video</span><strong>${esc(d.v.title)}</strong></a>
</div></section>`).join('\n');
  const front = read('src/front.html').replace(/\{\{(\w+)\}\}/g, (m, k) => fill[k] ?? m)
    .replace('href="front.css"', `href="front.css?v=${hash(fronts.css)}"`).replace('src="front.js"', `src="front.js?v=${hash(fronts.js)}"`);
  fs.mkdirSync(top, { recursive: true });
  fs.writeFileSync(path.join(top, 'index.html'), front);
  fs.writeFileSync(path.join(top, 'front.css'), fronts.css);
  fs.writeFileSync(path.join(top, 'front.js'), fronts.js);
  // A custom domain on GitHub Pages: keep it.
  if (fs.existsSync(path.join(root, 'CNAME'))) fs.copyFileSync(path.join(root, 'CNAME'), path.join(top, 'CNAME'));
  console.log('Built the front page with', doors.length, 'channels.');
})();
