'use strict';
(() => {
  const surface = document.querySelector('#scene, #world');
  if (!surface) return;
  // Leave native panning in charge. Some embedded browsers cancel the pointer
  // for a pan but never move the document. Recover only a missed vertical pan.
  let start, sequence = 0;
  const passive = {passive: true};
  const canPan = () => getComputedStyle(surface).touchAction.includes('pan-y')
    && (!window.visualViewport || visualViewport.scale === 1);
  surface.addEventListener('touchstart', event => {
    sequence++;
    start = null;
    if (!event.isTrusted || event.touches.length !== 1 || !canPan()) return;
    const finger = event.touches[0];
    start = {x: finger.clientX, y: finger.clientY, top: scrollY, sequence};
  }, passive);
  const cancel = () => { start = null; sequence++; };
  surface.addEventListener('touchcancel', cancel, passive);
  surface.addEventListener('touchmove', event => {
    if (event.touches.length !== 1 || event.defaultPrevented) cancel();
  }, passive);
  window.addEventListener('scroll', cancel, passive);
  surface.addEventListener('touchend', event => {
    const from = start;
    start = null;
    if (!from || event.touches.length || event.defaultPrevented) return;
    const finger = event.changedTouches[0];
    const dy = from.y - finger.clientY;
    if (Math.abs(dy) < 24 || Math.abs(dy) < 2 * Math.abs(from.x - finger.clientX)) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (from.sequence === sequence && scrollY === from.top && canPan()) {
        window.scrollBy({top: dy, behavior: 'instant'});
      }
    }));
  }, passive);
})();
