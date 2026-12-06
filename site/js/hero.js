/* The page logic: where the bat sits, how scroll zooms it, when each card pops.
   (From the approved hero.html: pose() and showCards() are unchanged.) */
(function () {
  'use strict';
  var hero = document.getElementById('hero');
  var slot = document.getElementById('slot');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }
  function span(p, a, b) { return smooth((p - a) / (b - a)); }

  // Scroll progress through the pinned hero, 0 at the top and 1 when it lets go.
  function progress() {
    var total = hero.offsetHeight - window.innerHeight;
    return total > 0 ? clamp(-hero.getBoundingClientRect().top / total, 0, 1) : 0;
  }

  // Three scroll steps. In each one the bat zooms out to make room, one card pops up,
  // the card goes away, and the bat zooms back in.
  var STEPS = [[0.10, 0.36], [0.38, 0.64], [0.66, 0.90]];
  var stage = document.querySelector('.stage');
  var phone = window.matchMedia('(max-width: 860px)');
  var born = performance.now();

  // Biggest bat that fits a box. The bat is twice as wide as it is tall.
  function fit(r) { return Math.min(r.width, r.height * 2); }

  function pose(p, now) {
    var shrink = 0, active = -1, local = 0;
    STEPS.forEach(function (s, i) {
      if (p >= s[0] && p <= s[1]) {
        local = (p - s[0]) / (s[1] - s[0]);
        shrink = span(local, 0, 0.22) * (1 - span(local, 0.78, 1));   // 1 = fully zoomed out
        active = i;
      }
    });
    var age = (now - born) / 1000;
    var arrive = reduce ? 1 : smooth(age / 1.1);                 // pop up on load
    var leave = span(p, 0.93, 1);                                // dissolve as the hero ends
    var r = slot.getBoundingClientRect();
    // Big = at rest. On a wide screen the bat may use the whole area above the words.
    // On a phone the card sits under the bat, so the bat stays in its own box.
    var big = fit(phone.matches ? r : stage.getBoundingClientRect()) * 0.97;
    // Small = while a card is showing. Never wider than the middle column.
    var small = Math.min(fit(r), big * 0.8);
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      w: (big + (small - big) * shrink) * (0.82 + 0.18 * arrive),
      S: p * 0.5,
      D: Math.max(1.4 * (1 - arrive), 1.4 * leave),
      active: active, local: local
    };
  }

  function showCards(st) {
    cards.forEach(function (card) {
      var mine = Number(card.dataset.step) === st.active;
      // only between 0.24 and 0.76 of the step, when the bat has finished zooming out
      var vis = mine ? Math.min(span(st.local, 0.24, 0.38), 1 - span(st.local, 0.62, 0.76)) : 0;
      card.style.opacity = vis.toFixed(3);
      card.style.visibility = vis < 0.01 ? 'hidden' : 'visible';
      card.style.transform = 'scale(' + (0.9 + 0.1 * vis).toFixed(3) + ')';
    });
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
    last = pose(progress(), now);
    window.batsyHero = last;                    // read by the overlap check, nothing else uses it
    showCards(last);
    // After the hero lets go, fade the moving background out so the sections
    // below sit on a calm page. Full until the hero unpins, gone once its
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
