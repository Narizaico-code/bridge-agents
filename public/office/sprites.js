// P1-03 · SPRITES PIXEL ART Y FUENTE BITMAP 5x7
// Fuente bitmap 5x7 y matrices 16x16 de animales y muebles, con caché.

export const C = {
  white: '#FFFFFF',
  black: '#000000',
  blue: '#0044FF',
  purple: '#6E00FF',
  yellow: '#FFE600',
  green: '#00C853',
  red: '#E60000',
};

export const TEXT_H = 9; // 7px de glifo + 2px para tildes

const FONT = {
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  ';': ['.....', '.##..', '.##..', '.....', '.##..', '..#..', '.#...'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  _: ['.....', '.....', '.....', '.....', '.....', '.....', '#####'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '\\': ['#....', '#....', '.#...', '..#..', '...#.', '....#', '....#'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '+': ['.....', '..#..', '..#..', '#####', '..#..', '..#..', '.....'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
  '%': ['##..#', '##..#', '...#.', '..#..', '.#...', '#..##', '#..##'],
  '#': ['.#.#.', '.#.#.', '#####', '.#.#.', '#####', '.#.#.', '.#.#.'],
  '@': ['.###.', '#...#', '#.###', '#.#.#', '#.###', '#....', '.####'],
  '*': ['.....', '#.#.#', '.###.', '#####', '.###.', '#.#.#', '.....'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '"': ['.#.#.', '.#.#.', '.#.#.', '.....', '.....', '.....', '.....'],
  '<': ['...#.', '..#..', '.#...', '#....', '.#...', '..#..', '...#.'],
  '>': ['.#...', '..#..', '...#.', '....#', '...#.', '..#..', '.#...'],
  '[': ['.###.', '.#...', '.#...', '.#...', '.#...', '.#...', '.###.'],
  ']': ['.###.', '...#.', '...#.', '...#.', '...#.', '...#.', '.###.'],
  '&': ['.##..', '#..#.', '#.#..', '.#...', '#.#.#', '#..#.', '.##.#'],
  '|': ['..#..', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  '·': ['.....', '.....', '.....', '..#..', '.....', '.....', '.....'],
  '¡': ['..#..', '.....', '..#..', '..#..', '..#..', '..#..', '..#..'],
  '¿': ['..#..', '.....', '..#..', '.#...', '#....', '#...#', '.###.'],
};

const MARKS = {
  acute: ['..#..', '.#...'],
  tilde: ['.#.#.', '#.#..'],
  diaeresis: ['.....', '.#.#.'],
};

const DIACRITICS = {
  Á: ['A', 'acute'],
  É: ['E', 'acute'],
  Í: ['I', 'acute'],
  Ó: ['O', 'acute'],
  Ú: ['U', 'acute'],
  Ü: ['U', 'diaeresis'],
  Ñ: ['N', 'tilde'],
};

export function cleanText(value) {
  return String(value ?? '')
    .toUpperCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fitText(value, maxChars) {
  const text = cleanText(value);
  if (!maxChars || text.length <= maxChars) return text;
  if (maxChars <= 2) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 2)}..`;
}

export function textWidth(value) {
  const text = cleanText(value);
  return text.length ? text.length * 6 - 1 : 0;
}

const textCache = new Map();

function textSprite(text, color) {
  const key = `${color}|${text}`;
  const hit = textCache.get(key);
  if (hit) return hit;
  const sprite = document.createElement('canvas');
  sprite.width = Math.max(1, textWidth(text));
  sprite.height = TEXT_H;
  const g = sprite.getContext('2d');
  g.fillStyle = color;
  let x = 0;
  for (const ch of text) {
    const [base, mark] = DIACRITICS[ch] || [ch, null];
    const rows = FONT[base] || FONT['?'];
    if (mark) {
      const shape = MARKS[mark];
      for (let r = 0; r < 2; r += 1) {
        for (let c = 0; c < 5; c += 1) {
          if (shape[r][c] === '#') g.fillRect(x + c, r, 1, 1);
        }
      }
    }
    for (let r = 0; r < 7; r += 1) {
      const row = rows[r];
      for (let c = 0; c < 5; c += 1) {
        if (row[c] === '#') g.fillRect(x + c, 2 + r, 1, 1);
      }
    }
    x += 6;
  }
  if (textCache.size > 800) textCache.clear();
  textCache.set(key, sprite);
  return sprite;
}

export function drawText(g, value, x, y, color, maxChars) {
  const text = fitText(value, maxChars);
  if (!text) return 0;
  const sprite = textSprite(text, color);
  g.drawImage(sprite, Math.floor(x), Math.floor(y));
  return sprite.width;
}

export function rect(g, x, y, w, h, color) {
  g.fillStyle = color;
  g.fillRect(Math.floor(x), Math.floor(y), Math.floor(w), Math.floor(h));
}

export function frame(g, x, y, w, h, color, t = 1) {
  rect(g, x, y, w, t, color);
  rect(g, x, y + h - t, w, t, color);
  rect(g, x, y, t, h, color);
  rect(g, x + w - t, y, t, h, color);
}

// Leyenda: . transparente · k negro · w blanco · f pelaje · s camisa

export const SPECIES = {
  cat: { fur: 'yellow', shirt: 'purple', eye: 'black', eyeBg: 'yellow' },
  fox: { fur: 'red', shirt: 'blue', eye: 'black', eyeBg: 'red' },
  frog: { fur: 'green', shirt: 'yellow', eye: 'black', eyeBg: 'white' },
  owl: { fur: 'blue', shirt: 'black', eye: 'black', eyeBg: 'white' },
  dog: { fur: 'white', shirt: 'red', eye: 'black', eyeBg: 'white' },
  bot: { fur: 'white', shirt: 'blue', eye: 'green', eyeBg: 'black' },
};

const HEADS = {
  cat: [
    '..kk........kk..',
    '.kffk......kffk.',
    '.kfwfk....kfwfk.',
    '.kffffffffffffk.',
    'kffffffffffffffk',
    'kfffeeffffeefffk',
    'kfffeeffffeefffk',
    'kfffwwwkkwwwfffk',
    '.kkwwwwwwwwwwkk.',
  ],
  fox: [
    '.kk..........kk.',
    'kffk........kffk',
    'kfwfk......kfwfk',
    'kfffkkkkkkkkfffk',
    'kffffffffffffffk',
    'kfffeeffffeefffk',
    'kfffeeffffeefffk',
    'kwwwwffkkffwwwwk',
    '.kkwwwwwwwwwwkk.',
  ],
  frog: [
    '..kkkk....kkkk..',
    '.kwwwwk..kwwwwk.',
    '.kweekk..kweekk.',
    'kkffffffffffffkk',
    'kffffffffffffffk',
    'kffffffffffffffk',
    'kffffffffffffffk',
    'kffkkkkkkkkkkffk',
    '.kffffffffffffk.',
  ],
  owl: [
    '.kk..........kk.',
    'kffk........kffk',
    'kfffkkkkkkkkfffk',
    'kffwwwwffwwwwffk',
    'kffweekffweekffk',
    'kffwwwwffwwwwffk',
    'kfffffyyyyfffffk',
    'kffffffyyffffffk',
    '.kkkkkkkkkkkkkk.',
  ],
  dog: [
    '....kkkkkkkk....',
    '...kffffffffk...',
    '.kkkffffffffkkk.',
    'kkkfffffffffkkk',
    'kkkffeeffeeffkkk',
    'kkkffeeffeeffkkk',
    'kkkfffkkkkfffkkk',
    'kkkfffkrrkfffkkk',
    '.kkkffffffffkkk.',
  ],
  bot: [
    '.......ky.......',
    '.......kk.......',
    '...kkkkkkkkkk...',
    '..kwwwwwwwwwwk..',
    '..kwkkkkkkkkwk..',
    '..kwkekkkkekwk..',
    '..kwkkkkkkkkwk..',
    '..kwwwwwwwwwwk..',
    '...kkkkkkkkkk...',
  ],
};

const EYES = {
  cat: [[4, 5], [5, 5], [4, 6], [5, 6], [10, 5], [11, 5], [10, 6], [11, 6]],
  fox: [[4, 5], [5, 5], [4, 6], [5, 6], [10, 5], [11, 5], [10, 6], [11, 6]],
  frog: [[3, 2], [4, 2], [11, 2], [12, 2]],
  owl: [[4, 4], [5, 4], [10, 4], [11, 4]],
  dog: [[5, 4], [6, 4], [5, 5], [6, 5], [9, 4], [10, 4], [9, 5], [10, 5]],
  bot: [[5, 5], [10, 5]],
};

const TORSOS = {
  stand: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfssssssfkk..',
    '..kkksssssskkk..',
  ],
  walk1: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfssssssfkk..',
    '..kkksssssskkk..',
  ],
  walk2: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfssssssfkk..',
  ],
  type1: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfssssssfkk..',
    '..kkffsssskkkk..',
  ],
  type2: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkkssssssfkk..',
    '..kkkkssssffkk..',
  ],
  read1: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfwwwwwwfkk..',
    '..kkkwwwwwwkkk..',
  ],
  read2: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfwwwwwwfkk..',
    '..kkkwkkkkwkkk..',
  ],
  alert1: [
    '..kfssssssssfk..',
    '..kkfssssssfkk..',
    '..kkksssssskkk..',
    '..kksssssssskk..',
    '..kkksssssskkk..',
  ],
  alert2: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkfssssssfkk..',
    '..kkksssssskkk..',
  ],
  sip: [
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kksssssssskk..',
    '..kkkssssssfkk..',
    '..kkkkssssffkk..',
  ],
};

const LEGS = {
  stand: ['..kkkkkkkkkkkk..', '..kkk......kkk..'],
  walk1: ['..kkkkkkkkkkkk..', '..kkk......kk...'],
  walk2: ['..kkkkkkkkkkkk..', '...kk......kkk..'],
};

const BOT_TORSO = [
  '....kkkkkkkk....',
  '...kbbbbbbbbk...',
  '...kbwbbbbwbk...',
  '...kbbbbbbbbk...',
  '....kkkkkkkk....',
];

const BOT_LEGS = {
  stand: ['....kk....kk....', '...kkk....kkk...'],
  walk1: ['....kk....kk....', '...kkk.....kk...'],
  walk2: ['....kk....kk....', '..kkk......kkk..'],
};

const CUP = ['.kk.', 'kwwk', 'kwwk', '.kk.'];

const spriteCache = new Map();

function charColors(animal) {
  const sp = SPECIES[animal] || SPECIES.cat;
  return {
    k: C.black,
    w: C.white,
    y: C.yellow,
    r: C.red,
    g: C.green,
    b: C.blue,
    p: C.purple,
    f: C[sp.fur],
    s: C[sp.shirt],
    e: C[sp.eye],
    d: C[sp.eyeBg],
  };
}

function paintRows(g, rows, x, y, colors) {
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    for (let c = 0; c < row.length; c += 1) {
      const ch = row[c];
      if (ch === '.') continue;
      const color = colors[ch];
      if (!color) continue;
      g.fillStyle = color;
      g.fillRect(x + c, y + r, 1, 1);
    }
  }
}

function buildSprite(animal, pose, mode) {
  const sprite = document.createElement('canvas');
  sprite.width = 16;
  sprite.height = 16;
  const g = sprite.getContext('2d');
  const colors = charColors(animal);
  const head = HEADS[animal] || HEADS.cat;
  paintRows(g, head, 0, 0, colors);

  const eyes = EYES[animal] || [];
  const eyeSet = new Set(eyes.map(([c, r]) => `${c},${r}`));
  if (mode === 'blink') {
    for (const [c, r] of eyes) {
      const below = eyeSet.has(`${c},${r + 1}`);
      g.fillStyle = below ? colors.d : colors.e;
      g.fillRect(c, r, 1, 1);
    }
  } else if (mode === 'down') {
    for (const [c, r] of eyes) {
      g.fillStyle = colors.d;
      g.fillRect(c, r, 1, 1);
    }
    for (const [c, r] of eyes) {
      g.fillStyle = colors.e;
      g.fillRect(c, r + 1, 1, 1);
    }
  }

  if (animal === 'bot') {
    const torso = BOT_TORSO.map((row) => (mode === 'blink' ? row.replace(/w/g, 'y') : row));
    paintRows(g, torso, 0, 9, colors);
    paintRows(g, BOT_LEGS[pose] || BOT_LEGS.stand, 0, 14, colors);
    if (mode === 'blink') {
      g.fillStyle = C.red;
      g.fillRect(7, 0, 1, 1);
    }
    return sprite;
  }

  const torso = TORSOS[pose] || TORSOS.stand;
  const legs = LEGS[pose] || LEGS.stand;
  paintRows(g, torso, 0, 9, colors);
  paintRows(g, legs, 0, 14, colors);
  if (pose === 'sip') paintRows(g, CUP, 11, 9, colors);
  return sprite;
}

export function drawSprite(g, animal, pose, mode, x, y) {
  const key = `${animal}|${pose}|${mode}`;
  let sprite = spriteCache.get(key);
  if (!sprite) {
    sprite = buildSprite(animal, pose, mode);
    spriteCache.set(key, sprite);
  }
  g.drawImage(sprite, Math.floor(x), Math.floor(y));
}
