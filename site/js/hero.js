/* The page logic: where the bat sits and how it arrives.
   (From the approved hero.html, without the pop-up cards and the pinned scroll.) */
(function () {
  'use strict';
  var hero = document.getElementById('hero');
  var slot = document.getElementById('slot');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }

  var stage = document.querySelector('.stage');
  var phone = window.matchMedia('(max-width: 860px)');
  var born = performance.now();

  // Biggest bat that fits a box. The bat is twice as wide as it is tall.
  function fit(r) { return Math.min(r.width, r.height * 2); }

  // The bat keeps its own slow rotation (in the shader); scroll no longer turns it.
  function pose(now) {
    var age = (now - born) / 1000;
    var arrive = reduce ? 1 : smooth(age / 1.1);                 // pop up on load
    var r = slot.getBoundingClientRect();
    // On a wide screen the bat may use the whole area above the words; on a phone, its own box.
    var big = fit(phone.matches ? r : stage.getBoundingClientRect()) * 0.97;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: big * (0.82 + 0.18 * arrive), S: 0, D: 1.4 * (1 - arrive) };
  }

  if (!hero || !slot || !stage || typeof LiquidChrome !== 'function') return;

  var last = { x: 0, y: 0, w: 0, S: 0, D: 0 };
  var canvas = document.getElementById('bg');
  var bg = LiquidChrome(canvas, function () { return last; });
  if (!bg) {                                    // no WebGL2: flat bat, everything else still works
    document.getElementById('fallback').style.display = 'block';
    document.getElementById('bg').style.display = 'none';
  }

  var t = 0, prev = performance.now();
  function frame(now) {
    var dt = Math.min((now - prev) / 1000, 0.05); prev = now;
    if (!reduce) t += dt;                       // reduced motion: the bat holds still
    last = pose(now);
    window.batsyHero = last;                    // read by the overlap check, nothing else uses it
    // As the hero scrolls away, fade the moving background out as a whole so the
    // hero melts into the page with no edge. Full while the hero fills the screen, gone once its
    // bottom edge is a quarter of the way up the screen. Not drawn while invisible.
    var fade = clamp((hero.getBoundingClientRect().bottom / window.innerHeight - 0.25) / 0.75, 0, 1);
    canvas.style.opacity = fade.toFixed(3);
    if (bg && fade > 0) bg.draw(t);
    if (!document.hidden) requestAnimationFrame(frame);
  }
  window.addEventListener('resize', function () { if (bg) bg.resize(); });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { prev = performance.now(); requestAnimationFrame(frame); }
  });
  requestAnimationFrame(frame);
})();
