// P1-03 · MAPA, CUBÍCULOS POR REPO, CAPA ESTÁTICA Y PATHFINDING BFS
import { C, drawText, frame, rect } from './sprites.js';

export const TILE = 16;
export const COLS = 46;
const WALL_ROWS = 4;
const LEFT_WALL_COLS = 3;
const RIGHT_WALL_COL = COLS - 1;
export const CORRIDOR_L = LEFT_WALL_COLS;
const CORRIDOR_R = COLS - 2;
export const AREA_COL0 = 4;
const AREA_COLS = 40;
const AREA_COL1 = AREA_COL0 + AREA_COLS - 1;
export const CUBICLE_COLS = 6;
const STATION_COLS = 6;
const STATION_BLOCK_ROWS = 4; // asiento, consola, placa, pasillo
const BAND_ROWS = 5; // cabecera de grupo, asiento, escritorio, placa, pasillo
const LOUNGE_ROWS = 6;
const STATIONS_PER_ROW = Math.floor((AREA_COLS + 1) / (STATION_COLS + 1));
const MAX_PER_CLUSTER = Math.floor(AREA_COLS / CUBICLE_COLS);
export const SEAT_DROP = 4; // el personaje sentado baja 4px y queda detrás del escritorio
export const SPEED = 48; // píxeles lógicos por segundo al caminar
export const BUBBLE_MS = 4500;

export const REPO_COLORS = ['blue', 'purple', 'green', 'red', 'yellow'];
const TEXT_ON = {
  blue: C.white,
  purple: C.white,
  red: C.white,
  green: C.black,
  yellow: C.black,
  black: C.white,
  white: C.black,
};

function repoKeyOf(repo) {
  const raw = String(repo || '').trim().replace(/[\\/]+$/, '');
  if (!raw) return 'SIN REPO';
  return raw.toLowerCase().replace(/\\/g, '/');
}

function repoLabelOf(repo) {
  const raw = String(repo || '').trim().replace(/[\\/]+$/, '');
  if (!raw) return 'SIN REPO';
  const parts = raw.split(/[\\/]/).filter(Boolean);
  return (parts[parts.length - 1] || 'REPO').toUpperCase();
}

export function isOrchestrator(session, tele) {
  if (tele && tele.state) return tele.state === 'orchestrating';
  if (String(session.state || '') === 'orchestrating') return true;
  return /gemini\s*neon/i.test(String(session.tool || '')) || /gemini\s*neon/i.test(String(session.id || ''));
}

export function buildLayout(items, colorFor) {
  const stationItems = items.filter((item) => item.orchestrator);
  const deskItems = items.filter((item) => !item.orchestrator);

  const stationRows = Math.max(1, Math.ceil(stationItems.length / STATIONS_PER_ROW));
  const bandStart = WALL_ROWS + 1 + stationRows * STATION_BLOCK_ROWS;

  // Agrupación visual por repositorio (un grupo muy grande se parte en varios bloques).
  const groups = [];
  const byKey = new Map();
  for (const item of deskItems) {
    const key = repoKeyOf(item.session.repo);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: repoLabelOf(item.session.repo), color: colorFor(key), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  const clusters = [];
  for (const group of groups) {
    for (let i = 0; i < group.items.length; i += MAX_PER_CLUSTER) {
      clusters.push({
        key: group.key,
        label: group.label,
        color: group.color,
        items: group.items.slice(i, i + MAX_PER_CLUSTER),
      });
    }
  }

  let col = AREA_COL0;
  let band = 0;
  for (const cluster of clusters) {
    const width = cluster.items.length * CUBICLE_COLS;
    if (col > AREA_COL0 && col + width > AREA_COL0 + AREA_COLS) {
      band += 1;
      col = AREA_COL0;
    }
    cluster.col = col;
    cluster.band = band;
    col += width + 1;
  }

  const bands = Math.max(1, band + 1);
  const dividerRow = bandStart + bands * BAND_ROWS;
  const rows = dividerRow + 1 + LOUNGE_ROWS;

  const desks = new Map();
  for (const cluster of clusters) {
    const row = bandStart + cluster.band * BAND_ROWS;
    cluster.row = row;
    cluster.desks = [];
    cluster.items.forEach((item, index) => {
      const c = cluster.col + index * CUBICLE_COLS;
      const desk = {
        id: item.id,
        kind: 'desk',
        col: c,
        x0: c * TILE,
        color: cluster.color,
        label: cluster.label,
        seatRow: row + 1,
        deskRow: row + 2,
        plateRow: row + 3,
        seat: { c: c + 1, r: row + 1 },
        approach: { c, r: row + 1 },
        slots: [
          { c, r: row + 2 },
          { c, r: row + 3 },
          { c: c + 1, r: row + 4 },
          { c: c + 2, r: row + 4 },
          { c: c + 3, r: row + 4 },
          { c: c + 4, r: row + 4 },
        ],
      };
      desks.set(desk.id, desk);
      cluster.desks.push(desk);
    });
  }

  stationItems.forEach((item, index) => {
    const sRow = Math.floor(index / STATIONS_PER_ROW);
    const c = AREA_COL0 + (index % STATIONS_PER_ROW) * (STATION_COLS + 1);
    const seatRow = WALL_ROWS + 1 + sRow * STATION_BLOCK_ROWS;
    const desk = {
      id: item.id,
      kind: 'station',
      col: c,
      x0: c * TILE,
      color: 'blue',
      label: 'MANDO',
      seatRow,
      deskRow: seatRow + 1,
      plateRow: seatRow + 2,
      seat: { c: c + 1, r: seatRow },
      approach: { c, r: seatRow },
      slots: [
        { c, r: seatRow + 1 },
        { c, r: seatRow + 2 },
        { c: c + 1, r: seatRow + 3 },
        { c: c + 2, r: seatRow + 3 },
        { c: c + 3, r: seatRow + 3 },
        { c: c + 4, r: seatRow + 3 },
      ],
    };
    desks.set(desk.id, desk);
  });

  const doorRow = bandStart + BAND_ROWS - 1;
  const door = { c: LEFT_WALL_COLS - 1, r: doorRow };

  const lounge = {
    dividerRow,
    row0: dividerRow + 1,
    furniture: [
      { kind: 'coffee', c0: 6, c1: 8, r0: dividerRow + 2, r1: dividerRow + 3 },
      { kind: 'table', c0: 14, c1: 19, r0: dividerRow + 2, r1: dividerRow + 3 },
      { kind: 'plant', c0: 28, c1: 29, r0: dividerRow + 1, r1: dividerRow + 2 },
      { kind: 'sofa', c0: 33, c1: 38, r0: dividerRow + 1, r1: dividerRow + 2 },
    ],
    spots: [],
  };

  const grid = new Uint8Array(COLS * rows);
  const block = (c, r) => {
    if (c >= 0 && r >= 0 && c < COLS && r < rows) grid[r * COLS + c] = 1;
  };
  const blockRect = (c0, r0, c1, r1) => {
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) block(c, r);
  };

  blockRect(0, 0, COLS - 1, WALL_ROWS - 1);
  for (let r = 0; r < rows; r += 1) {
    blockRect(0, r, LEFT_WALL_COLS - 1, r);
    block(RIGHT_WALL_COL, r);
  }
  blockRect(AREA_COL0, WALL_ROWS, AREA_COL1, WALL_ROWS);
  for (const desk of desks.values()) blockRect(desk.col + 1, desk.seatRow, desk.col + 5, desk.plateRow);
  blockRect(AREA_COL0, dividerRow, AREA_COL1, dividerRow);
  for (const piece of lounge.furniture) blockRect(piece.c0, piece.r0, piece.c1, piece.r1);
  grid[door.r * COLS + door.c] = 0;

  // Puntos de descanso: primero junto a la cafetera, luego mesa y sofá.
  const coffee = lounge.furniture[0];
  const cx = (coffee.c0 + coffee.c1) / 2;
  const cy = (coffee.r0 + coffee.r1) / 2;
  for (let r = lounge.row0; r < lounge.row0 + LOUNGE_ROWS; r += 1) {
    for (let c = CORRIDOR_L; c <= CORRIDOR_R; c += 1) {
      if (grid[r * COLS + c]) continue;
      lounge.spots.push({ c, r, d: Math.abs(c - cx) + Math.abs(r - cy) });
    }
  }
  lounge.spots.sort((a, b) => a.d - b.d || a.r - b.r || a.c - b.c);

  return {
    rows,
    width: COLS * TILE,
    height: rows * TILE,
    grid,
    desks,
    clusters,
    stationRows,
    bandStart,
    bands,
    dividerRow,
    lounge,
    door,
    doorRow,
  };
}

const DIRS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

export function findPath(grid, from, to) {
  const start = from.r * COLS + from.c;
  const goal = to.r * COLS + to.c;
  if (start === goal) return [];
  const prev = new Int32Array(grid.length).fill(-1);
  const queue = [start];
  prev[start] = start;
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === goal) break;
    const c = current % COLS;
    const r = (current - c) / COLS;
    for (const [dc, dr] of DIRS) {
      const nc = c + dc;
      const nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= COLS || nr >= grid.length / COLS) continue;
      const next = nr * COLS + nc;
      if (prev[next] !== -1) continue;
      if (grid[next] && next !== goal) continue;
      prev[next] = current;
      queue.push(next);
    }
  }
  if (prev[goal] === -1) return null;
  const path = [];
  let cursor = goal;
  while (cursor !== start) {
    const c = cursor % COLS;
    path.push({ c, r: (cursor - c) / COLS });
    cursor = prev[cursor];
  }
  return path.reverse();
}

/* ======================= CAPA ESTÁTICA ======================= */

export function drawLayerA(g, layout) {
  const { width, height } = layout;
  rect(g, 0, 0, width, height, C.white);

  // Piso en cuadrícula: un punto negro por esquina de tile.
  g.fillStyle = C.black;
  for (let r = WALL_ROWS; r < layout.rows; r += 1) {
    for (let c = CORRIDOR_L; c <= CORRIDOR_R; c += 1) {
      g.fillRect(c * TILE, r * TILE, 1, 1);
    }
  }

  // Alfombra de la zona de café/descanso.
  const loungeTop = layout.lounge.row0 * TILE;
  frame(
    g,
    AREA_COL0 * TILE + 2,
    loungeTop + 2,
    AREA_COLS * TILE - 4,
    LOUNGE_ROWS * TILE - 4,
    C.yellow,
    2,
  );

  // Muro superior con zócalo amarillo.
  rect(g, 0, 0, width, WALL_ROWS * TILE, C.black);
  rect(g, 0, WALL_ROWS * TILE - 2, width, 2, C.yellow);
  // Muros laterales.
  rect(g, 0, WALL_ROWS * TILE, LEFT_WALL_COLS * TILE, height - WALL_ROWS * TILE, C.black);
  rect(g, RIGHT_WALL_COL * TILE, WALL_ROWS * TILE, TILE, height - WALL_ROWS * TILE, C.black);

  // Ascensor / puerta de entrada.
  const ex = 0;
  const ey = (layout.doorRow - 2) * TILE;
  rect(g, ex + 2, ey + 2, 44, 12, C.white);
  drawText(g, 'ACCESO', ex + 7, ey + 3, C.black);
  rect(g, ex + 2, ey + 16, 44, 46, C.white);
  rect(g, ex + 23, ey + 16, 2, 46, C.black);
  rect(g, ex + 2, ey + 16, 44, 2, C.black);
  rect(g, ex + 2, ey + 60, 44, 2, C.black);
  rect(g, ex + 2, ey + 16, 2, 46, C.black);
  rect(g, ex + 44, ey + 16, 2, 46, C.black);

  // Cabecera de la zona de mando.
  rect(g, AREA_COL0 * TILE, WALL_ROWS * TILE, AREA_COLS * TILE, TILE, C.black);
  drawText(g, 'ZONA DE MANDO · ORQUESTACION', AREA_COL0 * TILE + 6, WALL_ROWS * TILE + 3, C.white);

  // Divisoria de la zona de café.
  rect(g, AREA_COL0 * TILE, layout.dividerRow * TILE, AREA_COLS * TILE, TILE, C.black);
  drawText(g, 'ZONA DE CAFE Y DESCANSO', AREA_COL0 * TILE + 6, layout.dividerRow * TILE + 3, C.white);

  // Contornos y cabeceras de cada grupo de repositorio.
  for (const cluster of layout.clusters) {
    const x = cluster.col * TILE;
    const y = cluster.row * TILE;
    const w = cluster.desks.length * CUBICLE_COLS * TILE;
    const h = (BAND_ROWS - 1) * TILE;
    frame(g, x, y, w, h, C[cluster.color], 2);
    rect(g, x + 2, y + 2, w - 4, 12, C[cluster.color]);
    frame(g, x, y, w, TILE, C.black, 1);
    drawText(
      g,
      `${cluster.label} x${cluster.items.length}`,
      x + 6,
      y + 3,
      TEXT_ON[cluster.color],
      Math.floor((w - 12) / 6),
    );
  }

  // Sillas (quedan detrás del personaje sentado).
  for (const desk of layout.desks.values()) {
    const sx = desk.seat.c * TILE;
    const sy = desk.seatRow * TILE;
    rect(g, sx - 3, sy + 6, 22, 14, C.black);
    rect(g, sx - 1, sy + 8, 18, 10, C.white);
  }
}
