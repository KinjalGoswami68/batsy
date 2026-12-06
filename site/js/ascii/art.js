// batsy's ASCII character library: every bat and pattern the site draws.
// Bats are written as left halves plus a centre column and mirrored, so each
// frame is exactly symmetric (test/site.test.js checks). A bat is a list of
// frames; each frame is a list of equal-length rows. Flapping cycles
// up -> level -> down -> level.
(function (root) {
  'use strict';

  const MIRROR = { '/': '\\', '\\': '/', '(': ')', ')': '(', '`': "'", "'": '`', '<': '>', '>': '<', '[': ']', ']': '[' };
  const mirror = (s) => [...s].reverse().map((c) => MIRROR[c] || c).join('');

  // halves: [[leftHalf, centreChar], ...] -> rows
  const build = (halves) => {
    const w = Math.max(...halves.map(([l]) => l.length));
    return halves.map(([l, c]) => l.padEnd(w) + c + mirror(l.padEnd(w)));
  };

  // ---------- The hero bat (51 x 8) ----------
  // Body is shared by all three frames, so the head stays perfectly still
  // while the wings move.
  const HERO_BODY = [
    ['      ', ' '],
    ['      ', ' '],
    ['      ', ' '],
    ['  /\\  ', ' '],
    ['/  \\__', '_'],
    ['    o ', ' '],
    ['      ', 'v'],
    ['`-.___', '_'],
  ];
  const HERO_WINGS = {
    up: [
      '  /\\               ',
      ' /  `-._           ',
      '/       `-._       ',
      '|           `-._   ',
      ' \\              `-.',
      '  \\     _         |',
      '   \\   / \\    _   \\',
      '    \\_/   \\__/ \\___',
    ],
    level: [
      '                   ',
      '                   ',
      '._                 ',
      '| `--..__          ',
      '|        ``--..__.-',
      ' \\     _          |',
      '  \\   / \\    _    \\',
      '   \\_/   \\__/ \\____',
    ],
    down: [
      '                   ',
      '                   ',
      '                   ',
      "               _.-'",
      "        __..--'  .-",
      "   _.-'`          |",
      ' /`  _    /\\  _   \\',
      '/__/ \\__/  \\/ \\____',
    ],
  };

  function heroFrame(name) {
    const wing = HERO_WINGS[name].map((row) => row.padEnd(19));
    return {
      left: wing.join('\n'),
      body: build(HERO_BODY).join('\n'),
      right: wing.map(mirror).join('\n'),
    };
  }
  const hero = { up: heroFrame('up'), level: heroFrame('level'), down: heroFrame('down') };

  // ---------- Flying bats (frames: up, level, down) ----------
  const medium = [
    build([
      ['\\\\     ', ' '],
      [' \\\\  /\\', '_'],
      ['  \\\\_(o', ' '],
      ['      \\', 'v'],
      ['       ', ' '],
    ]),
    build([
      ['       ', ' '],
      [' __  /\\', '_'],
      ['/  `-(o', ' '],
      ['      \\', 'v'],
      ['       ', ' '],
    ]),
    build([
      ['       ', ' '],
      ['     /\\', '_'],
      ['  _.-(o', ' '],
      [' /    \\', 'v'],
      ['/      ', ' '],
    ]),
  ];

  const small = [['\\(oo)/'], ['~(oo)~'], ['/(oo)\\']];
  const tiny = [['\\v/'], ['-v-'], ['/v\\']];

  // The order wings move through: up, level, down, level, up...
  const CYCLE = [0, 1, 2, 1];

  // ---------- Large compositions for the scroll interludes ----------
  // A wing membrane stretched across the page.
  const membrane = build([
    ['`-._                                   ', ' '],
    ['    `-._                   _.-\'`-._   ', ' '],
    ['        `-._           _.-\'        `-._', ' '],
    ['            `-._   _.-\'               `', '-'],
    ['                `-\'                    ', ' '],
    ['      \\___/\\___/\\___/\\___/\\___/\\___/\\__', '_'],
  ]);

  // A flock in V formation, built from the small bats.
  const flock = [
    '                                   \\(oo)/                                   ',
    '                          ~(oo)~              ~(oo)~                          ',
    '                 /(oo)\\                                /(oo)\\                 ',
    '        \\v/                                                          \\v/        ',
    ' -v-                                                                        -v- ',
  ];

  const api = { mirror, build, hero, medium, small, tiny, CYCLE, membrane, flock };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BatsyArt = api;
})(globalThis);
