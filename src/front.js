// The pile of cards turns a little towards the mouse.
const stage = document.querySelector('[data-tilt]');
if (matchMedia('(hover: hover)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  let queued = false;
  addEventListener('pointermove', e => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      stage.style.setProperty('--ry', (e.clientX / innerWidth - 0.5) * 16 + 'deg');
      stage.style.setProperty('--rx', (0.5 - e.clientY / innerHeight) * 10 + 'deg');
    });
  });
}
