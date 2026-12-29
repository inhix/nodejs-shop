/**
 * Pictures for the test shop (#781), drawn as SVG: no photos of others, no licences, nothing large in
 * the repository.
 */

export const DESIGN_ARTS = [
  'plain',
  'narrow-stripes',
  'wide-stripes',
  'small-check',
  'large-check',
  'small-dots',
  'large-dots',
  'wild-flowers',
  'roses',
  'lavender',
  'eucalyptus',
  'geometric',
  'birds',
  'foxes',
  'watercolour',
] as const;

export type DesignArt = (typeof DESIGN_ARTS)[number];

export const GOODS_ARTS = [
  'bed-linen',
  'towel',
  'tablecloth',
  'blanket',
  'buttons',
  'zip',
  'ribbon',
  'thread',
  'scissors',
  'needles',
] as const;

export type GoodsArt = (typeof GOODS_ARTS)[number];

export type Picture =
  | {
      readonly kind: 'fabric';
      readonly art: DesignArt;
      /** The cloth's own colour, and the pattern's on it. */
      readonly ground: string;
      readonly ink: string;
    }
  | { readonly kind: 'goods'; readonly art: GoodsArt; readonly colour: string };

export const PICTURE_SIZE = 800;

const LEAF = '#5f7a55';

/** A shape moved to a place in its tile, and turned. */
const at = (x: number, y: number, turn: number, shape: string) =>
  `<g transform="translate(${String(x)} ${String(y)}) rotate(${String(turn)})">${shape}</g>`;

const circle = (x: number, y: number, r: number, fill: string, more = '') =>
  `<circle cx="${String(x)}" cy="${String(y)}" r="${String(r)}" fill="${fill}" ${more}/>`;

const rect = (x: number, y: number, width: number, height: number, fill: string, more = '') =>
  `<rect x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}" fill="${fill}" ${more}/>`;

const path = (d: string, fill: string, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`;

const line = (d: string, colour: string, width: number) =>
  path(d, 'none', `stroke="${colour}" stroke-width="${String(width)}" stroke-linecap="round"`);

/** `count` copies of a shape around the middle. */
const around = (count: number, shape: (turn: number) => string) =>
  Array.from({ length: count }, (_, index) => shape((360 / count) * index)).join('');

function flower(petals: number, ink: string): string {
  const petal = around(petals, (turn) =>
    at(0, 0, turn, `<ellipse cx="0" cy="-13" rx="6.5" ry="11" fill="${ink}"/>`),
  );
  return petal + circle(0, 0, 6, '#e2b13c');
}

function rose(ink: string): string {
  const leaves = [40, 160, 280].map((turn) =>
    at(0, 0, turn, path('M0 -26 Q14 -44 0 -58 Q-14 -44 0 -26', LEAF)),
  );
  const petals = [
    circle(0, 0, 30, ink),
    circle(-5, -4, 22, '#ffffff', 'opacity="0.22"'),
    circle(3, 2, 15, ink),
    circle(-1, -1, 9, '#000000', 'opacity="0.18"'),
  ];
  return [...leaves, ...petals].join('');
}

function lavender(ink: string): string {
  const buds = [-60, -50, -40, -30, -20].map(
    (y, index) =>
      `<ellipse cx="-5" cy="${String(y)}" rx="${String(3 + index)}" ry="6" fill="${ink}"/>` +
      `<ellipse cx="5" cy="${String(y - 4)}" rx="${String(3 + index)}" ry="6" fill="${ink}"/>`,
  );
  return line('M0 45 Q4 0 0 -60', LEAF, 3) + buds.join('');
}

function eucalyptus(ink: string): string {
  const leaves = [-45, -20, 5, 30].map(
    (y) => circle(-13, y, 11, ink, 'opacity="0.85"') + circle(13, y - 8, 11, ink, 'opacity="0.65"'),
  );
  return line('M0 60 Q-6 0 0 -60', LEAF, 3) + leaves.join('');
}

const bird = (ink: string) =>
  path(
    'M0 0 Q-20 -26 -46 -22 Q-24 -8 -14 8 L-26 30 L0 14 L26 30 L14 8 Q24 -8 46 -22 Q20 -26 0 0',
    ink,
  );

function fox(ink: string): string {
  return [
    path('M-28 -30 L-12 -14 L12 -14 L28 -30 L26 6 L0 30 L-26 6 Z', ink),
    path('M-26 6 L-8 4 L0 30 Z M26 6 L8 4 L0 30 Z', '#ffffff', 'opacity="0.85"'),
    circle(-10, -2, 3, '#1c1b1d') + circle(10, -2, 3, '#1c1b1d') + circle(0, 26, 4, '#1c1b1d'),
  ].join('');
}

const tree = path('M0 -34 L16 0 L-16 0 Z M0 -16 L22 26 L-22 26 Z', LEAF);

/** One tile of a pattern that repeats: its size and what is in it. */
function tileOf(art: Exclude<DesignArt, 'plain' | 'watercolour'>, ink: string): [number, string] {
  switch (art) {
    case 'narrow-stripes':
      return [20, rect(0, 0, 7, 20, ink)];
    case 'wide-stripes':
      return [80, rect(0, 0, 40, 80, ink)];
    case 'small-check':
      return [
        24,
        rect(0, 0, 12, 24, ink, 'opacity="0.55"') + rect(0, 0, 24, 12, ink, 'opacity="0.55"'),
      ];
    case 'large-check':
      return [
        160,
        rect(0, 0, 70, 160, ink, 'opacity="0.5"') +
          rect(0, 0, 160, 70, ink, 'opacity="0.5"') +
          rect(112, 0, 6, 160, ink) +
          rect(0, 112, 160, 6, ink),
      ];
    case 'small-dots':
      return [32, circle(8, 8, 4.5, ink) + circle(24, 24, 4.5, ink)];
    case 'large-dots':
      return [120, circle(30, 30, 20, ink) + circle(90, 90, 20, ink)];
    case 'wild-flowers':
      return [
        160,
        at(35, 40, 10, flower(5, ink)) +
          at(115, 30, 60, flower(8, ink)) +
          at(75, 105, 30, flower(6, ink)) +
          at(130, 125, 0, `${line('M0 18 Q4 0 0 -14', LEAF, 3)}${circle(0, -16, 6, ink)}`) +
          at(25, 125, -40, `${line('M0 18 Q4 0 0 -14', LEAF, 3)}${circle(0, -16, 6, ink)}`),
      ];
    case 'roses':
      return [240, at(70, 70, 0, rose(ink)) + at(180, 175, 70, rose(ink))];
    case 'lavender':
      return [180, at(45, 80, -8, lavender(ink)) + at(130, 110, 10, lavender(ink))];
    case 'eucalyptus':
      return [200, at(50, 85, 20, eucalyptus(ink)) + at(145, 115, -35, eucalyptus(ink))];
    case 'geometric':
      return [
        120,
        path('M60 0 L120 60 L60 120 L0 60 Z', ink) +
          path('M60 30 L90 60 L60 90 L30 60 Z', '#ffffff', 'opacity="0.55"') +
          path('M0 0 L24 0 L0 24 Z M120 120 L96 120 L120 96 Z', ink, 'opacity="0.6"'),
      ];
    case 'birds':
      return [
        200,
        at(55, 55, -15, bird(ink)) + at(150, 100, 20, bird(ink)) + at(60, 155, 5, bird(ink)),
      ];
    case 'foxes':
      return [
        200,
        at(50, 55, 0, fox(ink)) +
          at(150, 150, 0, fox(ink)) +
          at(150, 50, 0, tree) +
          at(50, 150, 0, tree),
      ];
  }
}

const SPOTS: readonly (readonly [x: number, y: number, r: number])[] = [
  [120, 140, 130],
  [420, 90, 110],
  [690, 210, 150],
  [250, 400, 150],
  [560, 450, 130],
  [90, 660, 140],
  [390, 700, 120],
  [700, 690, 150],
];

/** Soft folds and the threads of the cloth, over everything. */
const CLOTH = `
  <linearGradient id="folds" x1="0" y1="0" x2="1" y2="0.35">
    <stop offset="0" stop-color="#fff" stop-opacity="0.16"/><stop offset="0.18" stop-color="#000" stop-opacity="0.12"/>
    <stop offset="0.3" stop-color="#fff" stop-opacity="0.14"/><stop offset="0.52" stop-color="#000" stop-opacity="0.05"/>
    <stop offset="0.68" stop-color="#fff" stop-opacity="0.18"/><stop offset="0.82" stop-color="#000" stop-opacity="0.14"/>
    <stop offset="1" stop-color="#fff" stop-opacity="0.06"/>
  </linearGradient>
  <pattern id="threads" width="6" height="6" patternUnits="userSpaceOnUse">
    <path d="M0 0H3V3H0Z M3 3H6V6H3Z" fill="#000" opacity="0.05"/>
  </pattern>`;

const whole = (fill: string, more = '') => rect(0, 0, PICTURE_SIZE, PICTURE_SIZE, fill, more);

function fabricParts(art: DesignArt, ground: string, ink: string): { defs: string; body: string } {
  const cloth = whole('url(#threads)') + whole('url(#folds)');
  if (art === 'plain') return { defs: CLOTH, body: whole(ground) + cloth };
  if (art === 'watercolour') {
    const spots = SPOTS.map(([x, y, r], index) =>
      circle(x, y, r, ink, `opacity="${index % 2 === 0 ? '0.6' : '0.35'}" filter="url(#soft)"`),
    );
    return {
      defs: `${CLOTH}<filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="32"/></filter>`,
      body: whole(ground) + spots.join('') + cloth,
    };
  }
  const [size, tile] = tileOf(art, ink);
  const side = String(size);
  return {
    defs: `${CLOTH}<pattern id="tile" width="${side}" height="${side}" patternUnits="userSpaceOnUse">${tile}</pattern>`,
    body: whole(ground) + whole('url(#tile)') + cloth,
  };
}

const EDGE = 'stroke="#000" stroke-opacity="0.18" stroke-width="3"';
const SHADE = 'opacity="0.12"';

/** A pile of folded cloth, each layer rounded at its fold. */
const pile = (layers: readonly (readonly [y: number, height: number])[], colour: string) =>
  layers
    .map(
      ([y, height]) =>
        rect(150, y, 500, height, colour, `rx="${String(height / 2)}" ${EDGE}`) +
        rect(170, y + height * 0.62, 460, height * 0.2, '#000', `rx="6" ${SHADE}`),
    )
    .join('');

function button(x: number, y: number, r: number, colour: string): string {
  const holes = [-1, 1].flatMap((dx) =>
    [-1, 1].map((dy) => circle(x + dx * r * 0.2, y + dy * r * 0.2, r * 0.09, '#2b2622')),
  );
  return (
    circle(x, y, r, colour, EDGE) +
    circle(x, y, r * 0.74, 'none', 'stroke="#000" stroke-opacity="0.2" stroke-width="5"') +
    holes.join('')
  );
}

function goodsBody(art: GoodsArt, colour: string): string {
  switch (art) {
    case 'bed-linen':
      return (
        pile(
          [
            [520, 90],
            [430, 90],
          ],
          colour,
        ) +
        rect(180, 250, 440, 180, '#ffffff', `rx="70" ${EDGE}`) +
        rect(180, 250, 440, 180, colour, 'rx="70" opacity="0.55"')
      );
    case 'towel':
      return (
        rect(230, 130, 340, 540, colour, `rx="18" ${EDGE}`) +
        [180, 205, 580, 605].map((y) => rect(230, y, 340, 12, '#fff', 'opacity="0.5"')).join('') +
        rect(395, 130, 10, 540, '#000', SHADE)
      );
    case 'tablecloth':
      return (
        path(
          'M130 300 H670 L710 610 Q650 570 590 620 Q520 570 450 620 Q380 570 310 620 Q240 570 90 610 Z',
          colour,
          EDGE,
        ) +
        `<ellipse cx="400" cy="300" rx="270" ry="70" fill="${colour}" ${EDGE}/>` +
        path(
          'M250 360 L230 590 M400 372 L400 595 M550 360 L570 590',
          'none',
          'stroke="#000" stroke-opacity="0.12" stroke-width="12"',
        )
      );
    case 'blanket':
      return (
        pile(
          [
            [530, 110],
            [420, 110],
            [310, 110],
          ],
          colour,
        ) +
        Array.from({ length: 24 }, (_, index) =>
          line(`M${String(172 + index * 20)} 640 V672`, colour, 5),
        ).join('')
      );
    case 'buttons':
      return (
        button(290, 290, 120, colour) +
        button(530, 330, 95, colour) +
        button(360, 545, 105, colour) +
        button(590, 560, 70, colour)
      );
    case 'zip':
      return (
        rect(300, 90, 200, 620, colour, EDGE) +
        Array.from({ length: 29 }, (_, index) =>
          rect(index % 2 === 0 ? 378 : 398, 100 + index * 21, 24, 11, '#c9b27a', 'rx="3"'),
        ).join('') +
        rect(368, 330, 64, 80, '#b59b5c', `rx="14" ${EDGE}`) +
        rect(386, 400, 28, 100, '#c9b27a', `rx="12" ${EDGE}`)
      );
    case 'ribbon':
      return (
        path(
          'M330 400 L250 700 L330 660 L380 700 L410 420 Z M470 400 L550 700 L470 660 L420 700 L390 420 Z',
          colour,
          EDGE,
        ) +
        path(
          'M400 380 Q180 180 150 330 Q140 480 400 380 Q620 180 650 330 Q660 480 400 380',
          colour,
          EDGE,
        ) +
        rect(355, 325, 90, 110, colour, `rx="24" ${EDGE}`)
      );
    case 'thread':
      return (
        rect(270, 170, 260, 60, '#d9b98a', `rx="14" ${EDGE}`) +
        rect(300, 230, 200, 340, colour, EDGE) +
        Array.from({ length: 16 }, (_, index) =>
          line(
            `M302 ${String(246 + index * 21)} L498 ${String(238 + index * 21)}`,
            'rgba(0,0,0,0.16)',
            3,
          ),
        ).join('') +
        rect(270, 570, 260, 60, '#d9b98a', `rx="14" ${EDGE}`) +
        line('M498 540 Q620 560 600 680', colour, 5)
      );
    case 'scissors':
      return (
        path(
          'M392 430 L300 110 Q330 100 350 140 L430 420 Z M408 430 L500 110 Q470 100 450 140 L370 420 Z',
          '#c3c8cc',
          EDGE,
        ) +
        `<ellipse cx="300" cy="580" rx="75" ry="105" transform="rotate(20 300 580)" fill="none" stroke="${colour}" stroke-width="34"/>` +
        `<ellipse cx="500" cy="580" rx="75" ry="105" transform="rotate(-20 500 580)" fill="none" stroke="${colour}" stroke-width="34"/>` +
        line('M385 430 L340 490', colour, 34) +
        line('M415 430 L460 490', colour, 34) +
        circle(400, 420, 16, '#8b9196')
      );
    case 'needles':
      return (
        rect(210, 170, 380, 460, colour, `rx="24" ${EDGE}`) +
        [280, 340, 400, 460, 520]
          .map(
            (x) =>
              rect(x - 10, 230, 20, 110, '#eef0f1', `rx="5" ${EDGE}`) +
              path(`M${String(x - 6)} 340 H${String(x + 6)} L${String(x)} 570 Z`, '#eef0f1', EDGE),
          )
          .join('')
      );
  }
}

/** The picture as an SVG document. */
export function draw(picture: Picture): string {
  const { defs, body } =
    picture.kind === 'fabric'
      ? fabricParts(picture.art, picture.ground, picture.ink)
      : {
          defs: '',
          body:
            whole('#efe9df') +
            '<ellipse cx="400" cy="690" rx="290" ry="34" fill="#000" opacity="0.08"/>' +
            goodsBody(picture.art, picture.colour),
        };
  const size = String(PICTURE_SIZE);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><defs>${defs}</defs>${body}</svg>`;
}
