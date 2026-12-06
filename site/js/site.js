// Shared site behaviour: motion settings, scroll reveals, the navigation bar,
// the copy button and the small flapping bat in the brand.
(function () {
  'use strict';

  const html = document.documentElement;
  html.classList.add('js');

  // Motion settings every other script reads. "Reduced" follows the visitor's
  // system setting; "lowPower" is a guess at a slow phone (few cores, little
  // memory, or Data Saver on), where we keep the look but drop continuous motion.
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const connection = navigator.connection || {};
  const lowPower =
    (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4 || connection.saveData === true;
  window.batsyMotion = { reduced: () => reducedQuery.matches, lowPower };
  html.classList.toggle('low-power', lowPower);

  // Reveal sections as they scroll in. Without IntersectionObserver (very old
  // browsers) or with reduced motion, everything is simply shown.
  const revealables = document.querySelectorAll('[data-reveal]');
  if (!('IntersectionObserver' in window) || reducedQuery.matches) {
    revealables.forEach((el) => el.classList.add('is-in'));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-in');
            io.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );
    revealables.forEach((el) => io.observe(el));
  }

  // The navigation bar gets a background once the page has scrolled, and the
  // page's scroll progress (0..1) feeds the moving light in the background.
  const nav = document.querySelector('[data-nav]');
  if (nav) {
    let queued = false;
    const update = () => {
      nav.classList.toggle('is-scrolled', window.scrollY > 24);
      const max = document.documentElement.scrollHeight - window.innerHeight;
      html.style.setProperty('--scroll', max > 0 ? (window.scrollY / max).toFixed(3) : '0');
      queued = false;
    };
    window.addEventListener(
      'scroll',
      () => {
        if (!queued) {
          queued = true;
          requestAnimationFrame(update);
        }
      },
      { passive: true },
    );
    update();
  }

  // Copy buttons (the chrome://extensions address).
  for (const button of document.querySelectorAll('[data-copy]')) {
    const status = button.closest('.step-visual')?.querySelector('[data-copy-status]');
    button.addEventListener('click', async () => {
      const text = button.getAttribute('data-copy');
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copied';
        if (status) status.textContent = 'Copied. Paste it into the address bar and press Enter.';
      } catch {
        // Clipboard blocked (e.g. opened from a file): select the text instead.
        const code = button.parentElement.querySelector('code');
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (status) status.textContent = 'Selected. Press Ctrl+C (or Cmd+C) to copy.';
      }
      setTimeout(() => (button.textContent = 'Copy'), 2400);
    });
  }

  // The small bat next to the wordmark flaps through its wing frames.
  const brandBat = document.querySelector('[data-brand-bat]');
  if (brandBat && !reducedQuery.matches) {
    const frames = ['\\(oo)/', '~(oo)~', '/(oo)\\', '~(oo)~'];
    let i = 0;
    setInterval(() => {
      if (!document.hidden) brandBat.textContent = frames[(i = (i + 1) % frames.length)];
    }, lowPower ? 220 : 140);
  }

  // Jumping to a section sends a small flock of bats across (see ascii/sky.js).
  for (const link of document.querySelectorAll('[data-flock]')) {
    link.addEventListener('click', () => window.dispatchEvent(new Event('batsy:flock')));
  }
})();
