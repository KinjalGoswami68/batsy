/* The hero's moving parts: the small rotating bat and the goo button. One animation loop drives
   both, and it stops whenever the hero is off screen or the tab is hidden (the morphing words,
   which are CSS, pause with it).
   Reduced motion: a still bat, a plain pill, no morph. No WebGL: a flat bat and a plain pill.
   Touch screens: the goo plays on its own and follows a finger; too slow, and it's the plain pill. */
(function () {
  'use strict';
  var hero = document.getElementById('hero');
  if (!hero) return;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var touch = window.matchMedia('(hover: none)').matches;
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  var bat = typeof ChromeBat === 'function' ? ChromeBat(document.getElementById('bat')) : null;
  if (!bat) {                                   // no WebGL2: the flat bat drawing instead
    document.getElementById('fallback').style.display = 'block';
    document.getElementById('bat').style.display = 'none';
  }

  // The goo wherever motion is allowed and WebGL works, phones included.
  var cta = document.querySelector('#hero .cta'), goo = null;
  if (!reduce && typeof GooButton === 'function') {
    // Shown first, so the canvas has a size when the goo measures it; hidden again if WebGL fails.
    hero.classList.add('goo-on');
    goo = GooButton(cta, document.getElementById('goo'), { touch: touch });
    if (!goo) hero.classList.remove('goo-on');
  }

  var onScreen = true, running = false, t = 0, prev = 0, born = performance.now();
  function frame(now) {
    if (!onScreen || document.hidden) { running = false; return; }
    var dt = Math.min((now - prev) / 1000, 0.05); prev = now;
    if (!reduce) t += dt;
    // the bat dissolves in over the first second
    if (bat) bat.draw(t, reduce ? 0 : 1.4 * (1 - clamp((now - born) / 1100, 0, 1)));
    // the goo gave up (too slow even at its lowest resolution): back to the plain CSS pill
    if (goo && goo.frame(now) === false) { goo = null; hero.classList.remove('goo-on'); cta.style.transform = ''; }
    requestAnimationFrame(frame);
  }
  function start() {
    if (running || !onScreen || document.hidden) return;
    running = true; prev = performance.now();
    requestAnimationFrame(frame);
  }
  function still() {                            // reduced motion: draw everything once
    if (bat) bat.draw(0, 0);
  }

  // Off screen: everything holds still, the CSS morph included.
  new IntersectionObserver(function (entries) {
    onScreen = entries[0].isIntersecting;
    hero.classList.toggle('is-off', !onScreen);
    start();
  }).observe(hero);
  document.addEventListener('visibilitychange', start);
  window.addEventListener('resize', function () {
    if (bat) bat.resize();
    if (goo) goo.resize();
    if (reduce) still();
  });
  if (reduce) still();
  start();
})();
