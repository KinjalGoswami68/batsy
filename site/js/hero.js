/* The hero's moving parts: the line field behind it, the small rotating bat and the goo button.
   One animation loop drives all three, and it stops whenever the hero is off screen or the tab is
   hidden (the morphing words, which are CSS, pause with it).
   Reduced motion: still lines, a still bat, a plain pill, no morph.
   Phones and touch screens: fewer lines and a plain pill. No WebGL: a flat bat and a plain pill. */
(function () {
  'use strict';
  var hero = document.getElementById('hero');
  if (!hero) return;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var phone = window.matchMedia('(max-width: 700px), (hover: none)').matches;
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  var linesCv = document.getElementById('lines');
  var field = typeof LineRipple === 'function' ? LineRipple(linesCv, { phone: phone }) : null;

  var bat = typeof ChromeBat === 'function' ? ChromeBat(document.getElementById('bat')) : null;
  if (!bat) {                                   // no WebGL2: the flat bat drawing instead
    document.getElementById('fallback').style.display = 'block';
    document.getElementById('bat').style.display = 'none';
  }

  // The goo only where it can be enjoyed: a mouse, a wide screen and motion allowed.
  var goo = null;
  if (!reduce && !phone && typeof GooButton === 'function') {
    // Shown first, so the canvas has a size when the goo measures it; hidden again if WebGL fails.
    hero.classList.add('goo-on');
    goo = GooButton(document.querySelector('#hero .cta'), document.getElementById('goo'));
    if (!goo) hero.classList.remove('goo-on');
  }

  var onScreen = true, running = false, t = 0, prev = 0, born = performance.now();
  function frame(now) {
    if (!onScreen || document.hidden) { running = false; return; }
    var dt = Math.min((now - prev) / 1000, 0.05); prev = now;
    if (!reduce) t += dt;
    // The lines are fixed to the window: fade them out as the hero scrolls away, so it melts into
    // the page with no edge. Full while the hero fills the screen, gone once its bottom is a
    // quarter of the way up.
    var fade = clamp((hero.getBoundingClientRect().bottom / window.innerHeight - 0.25) / 0.75, 0, 1);
    linesCv.style.opacity = fade.toFixed(3);
    if (field && !reduce && fade > 0) field.frame(now);
    // the bat dissolves in over the first second
    if (bat) bat.draw(t, reduce ? 0 : 1.4 * (1 - clamp((now - born) / 1100, 0, 1)));
    if (goo) goo.frame(now);
    requestAnimationFrame(frame);
  }
  function start() {
    if (running || !onScreen || document.hidden) return;
    running = true; prev = performance.now();
    requestAnimationFrame(frame);
  }
  function still() {                            // reduced motion: draw everything once
    if (field) field.frame(0);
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
    if (field) field.resize();
    if (bat) bat.resize();
    if (goo) goo.resize();
    if (reduce) still();
  });
  if (reduce) still();
  start();
})();
