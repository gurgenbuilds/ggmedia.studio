const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Parts slide in when they come into view.
const seen = new IntersectionObserver(list => list.filter(e => e.isIntersecting).forEach((e, i) => {
  e.target.style.setProperty('--delay', Math.min(i * 0.07, 0.35) + 's');
  e.target.classList.add('in');
  seen.unobserve(e.target);
}), { rootMargin: '0px 0px -8% 0px' });
$$('.reveal').forEach(el => seen.observe(el));

// The logo's eye follows the mouse; without a mouse it looks around by itself.
if (!calm) {
  const eyes = $$('[data-eye]');
  const look = (el, x, y) => { el.style.setProperty('--ex', x + 'px'); el.style.setProperty('--ey', y + 'px'); };
  let queued = false;
  addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      for (const el of eyes) {
        const b = el.getBoundingClientRect(), dx = e.clientX - (b.left + b.width * .49), dy = e.clientY - (b.top + b.height * .37);
        const far = Math.hypot(dx, dy) || 1, pull = Math.min(1, far / 160);
        look(el, -55 + dx / far * 58 * pull, -13 + dy / far * 34 * pull);
      }
    });
  });
  if (!matchMedia('(hover: hover)').matches) {
    const spots = [[0, 0], [-110, -10], [-55, 18], [-20, -40], [-90, -35]];
    let i = 0;
    setInterval(() => { i = (i + 1) % spots.length; eyes.forEach(el => look(el, ...spots[i])); }, 2200);
  }
}

// Search and topics.
const cards = $$('.grid .card'), search = $('#search'), status = $('.status'), grid = $('.grid');
let topic = '';
function filter() {
  const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let n = 0;
  for (const c of cards) {
    const title = $('.title', c).textContent.toLowerCase();
    c.hidden = !(words.every(w => title.includes(w)) && (!topic || c.dataset.topics.split('|').includes(topic)));
    if (!c.hidden) { n++; c.classList.add('in'); }
  }
  const on = words.length || topic;
  grid.classList.toggle('filtered', !!on);
  status.textContent = !on ? '' : n ? `${n} ${n === 1 ? 'video' : 'videos'}` : 'No video about that yet.';
}
search.addEventListener('input', filter);
$$('[data-topic]').forEach(b => b.addEventListener('click', () => {
  topic = b.dataset.topic;
  $$('[data-topic]').forEach(x => x.setAttribute('aria-pressed', x === b));
  filter();
}));

// Videos play on the page. YouTube's player needs a real web address, so a local copy opens YouTube.
const player = $('.player'), frame = $('.frame');
if (location.protocol.startsWith('http') && !document.documentElement.dataset.preview) document.addEventListener('click', e => {
  const a = e.target.closest('a[data-video]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  const f = document.createElement('iframe');
  f.src = `https://www.youtube-nocookie.com/embed/${a.dataset.video}?autoplay=1&rel=0`;
  f.title = $('.title', a).textContent;
  f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  f.allowFullscreen = true;
  f.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.replaceChildren(f);
  player.showModal();
});
player.addEventListener('close', () => frame.replaceChildren());
player.addEventListener('click', e => { if (e.target === player || e.target.closest('.close')) player.close(); });

// Contact form.
const form = $('[data-contact]'), answer = $('.answer');
form?.addEventListener('submit', async e => {
  e.preventDefault();
  const button = $('button', form);
  button.disabled = true; answer.textContent = 'Sending…';
  try {
    const r = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(form) });
    if (!r.ok) throw 0;
    form.reset(); answer.textContent = 'Thanks, your message is on its way!';
  } catch { answer.textContent = 'That didn’t work. Your message is still here, please try again.'; }
  button.disabled = false;
});
