// P1-03 · RENDERER DE LA OFICINA PIXEL SOBRE <canvas>
// Dibuja capas estáticas, monitores animados, personajes, globos y resaltados.
import { C, cleanText, drawSprite, drawText, fitText, frame, rect, textWidth } from './sprites.js';
import { AREA_COL0, CUBICLE_COLS, TILE, drawLayerA } from './layout.js';

const ROLE_COLOR = {
  ORQUESTADOR: 'blue',
  JEFE: 'purple',
  EXTRA: 'red',
  EJECUTOR: 'green',
  JUEZ: 'yellow',
};

export function createRenderer({ canvas, ctx, state, agents, deps, stateOf }) {
  function ensureLayers() {
    const layout = state.layout;
    if (!state.layerA) {
      const a = document.createElement('canvas');
      a.width = layout.width;
      a.height = layout.height;
      drawLayerA(a.getContext('2d'), layout);
      state.layerA = a;
    }
    if (!state.layerB) {
      const b = document.createElement('canvas');
      b.width = layout.width;
      b.height = layout.height;
      const sessionsById = new Map(deps.getSessions().map((session) => [session.id, session]));
      drawLayerB(b.getContext('2d'), layout, sessionsById);
      state.layerB = b;
    }
  }

  function drawLayerB(g, layout, sessionsById) {
    for (const desk of layout.desks.values()) {
      const session = sessionsById.get(desk.id);
      const x = desk.x0 + TILE;
      const y = desk.deskRow * TILE;

      if (desk.kind === 'station') {
        rect(g, x, y, 64, 16, C.black);
        rect(g, x + 2, y + 2, 60, 12, C.blue);
        for (let i = 0; i < 6; i += 1) rect(g, x + 6 + i * 9, y + 5, 5, 3, i % 2 ? C.white : C.yellow);
        rect(g, x + 6, y + 10, 52, 1, C.black);
      } else {
        rect(g, x, y, 64, 16, C.black);
        rect(g, x + 2, y + 2, 60, 12, C.white);
        rect(g, x + 2, y + 11, 60, 3, C[desk.color]);
        // Teclado.
        rect(g, x + 6, y + 4, 22, 6, C.black);
        for (let i = 0; i < 6; i += 1) {
          rect(g, x + 8 + i * 3, y + 5, 1, 1, C.white);
          rect(g, x + 8 + i * 3, y + 7, 1, 1, C.white);
        }
      }

      // Placa con el ID de la sesión (dos líneas de 9 caracteres).
      const py = desk.plateRow * TILE;
      rect(g, x, py, 64, 17, C.black);
      const role = desk.kind === 'station' ? 'ORQUESTADOR' : String(session?.role || 'EJECUTOR');
      rect(g, x + 1, py + 1, 4, 15, C[ROLE_COLOR[role] || 'green']);
      const id = cleanText(desk.id);
      drawText(g, id.slice(0, 9), x + 7, py, C.white);
      drawText(g, id.slice(9, 18), x + 7, py + 7, C.white);
    }

    // Muebles de la zona de café/descanso.
    for (const piece of layout.lounge.furniture) {
      const x = piece.c0 * TILE;
      const y = piece.r0 * TILE;
      if (piece.kind === 'coffee') {
        rect(g, x, y, 48, 32, C.black);
        rect(g, x + 2, y + 2, 44, 28, C.red);
        rect(g, x + 5, y + 5, 22, 14, C.black);
        rect(g, x + 7, y + 7, 18, 4, C.green);
        rect(g, x + 7, y + 13, 10, 1, C.white);
        rect(g, x + 7, y + 15, 14, 1, C.white);
        rect(g, x + 31, y + 5, 12, 22, C.black);
        rect(g, x + 33, y + 16, 8, 9, C.white);
        rect(g, x + 33, y + 16, 8, 2, C.black);
      } else if (piece.kind === 'table') {
        rect(g, x, y + 6, 8, 20, C.black);
        rect(g, x + 88, y + 6, 8, 20, C.black);
        rect(g, x + 8, y + 2, 80, 28, C.black);
        rect(g, x + 10, y + 4, 76, 24, C.white);
        rect(g, x + 10, y + 4, 76, 2, C.black);
        rect(g, x + 24, y + 12, 6, 6, C.yellow);
        rect(g, x + 62, y + 14, 6, 6, C.blue);
        rect(g, x + 42, y + 10, 10, 10, C.black);
        rect(g, x + 44, y + 12, 6, 6, C.white);
      } else if (piece.kind === 'plant') {
        rect(g, x + 8, y + 18, 16, 14, C.black);
        rect(g, x + 10, y + 20, 12, 10, C.red);
        rect(g, x + 6, y + 2, 20, 18, C.black);
        rect(g, x + 8, y + 4, 16, 14, C.green);
        rect(g, x + 15, y + 4, 2, 14, C.black);
        rect(g, x + 2, y + 8, 8, 8, C.black);
        rect(g, x + 4, y + 10, 4, 4, C.green);
        rect(g, x + 22, y + 6, 8, 8, C.black);
        rect(g, x + 24, y + 8, 4, 4, C.green);
      } else if (piece.kind === 'sofa') {
        rect(g, x, y + 4, 96, 28, C.black);
        rect(g, x + 2, y + 6, 92, 24, C.purple);
        rect(g, x + 2, y + 6, 92, 6, C.black);
        rect(g, x + 2, y + 12, 92, 2, C.black);
        rect(g, x + 31, y + 14, 2, 16, C.black);
        rect(g, x + 63, y + 14, 2, 16, C.black);
      }
    }
  }

  function drawScreen(g, x, y, st, clock, seed) {
    const w = 24;
    const h = 16;
    if (st === 'typing') {
      rect(g, x, y, w, h, C.green);
      const tick = Math.floor((clock + seed) / 180);
      for (let i = 0; i < 4; i += 1) {
        const len = 6 + ((tick * 7 + i * 13 + seed) % 14);
        rect(g, x + 2, y + 2 + i * 3, Math.min(len, 20), 1, C.black);
      }
    } else if (st === 'reading') {
      rect(g, x, y, w, h, C.blue);
      rect(g, x + 3, y + 2, 18, 12, C.white);
      rect(g, x + 5, y + 4, 12, 1, C.black);
      rect(g, x + 5, y + 7, 14, 1, C.black);
      rect(g, x + 5, y + 10, 8, 1, C.black);
      const row = Math.floor((clock + seed) / 500) % 3;
      rect(g, x + 4, y + 3 + row * 3, 16, 3, C.yellow);
    } else if (st === 'running_cmd') {
      rect(g, x, y, w, h, C.black);
      const tick = Math.floor((clock + seed) / 140);
      for (let i = 0; i < 4; i += 1) {
        const len = 4 + ((tick * 5 + i * 11 + seed) % 16);
        rect(g, x + 2, y + 2 + i * 3, Math.min(len, 20), 1, C.green);
      }
      if (Math.floor(clock / 300) % 2) rect(g, x + 2, y + 13, 3, 2, C.green);
    } else if (st === 'blocked_startup') {
      // P3-05 · Pantalla de alerta: rojo sólido con signo de exclamación.
      rect(g, x, y, w, h, Math.floor(clock / 300) % 2 ? C.red : C.yellow);
      rect(g, x + 11, y + 2, 3, 8, C.black);
      rect(g, x + 11, y + 12, 3, 3, C.black);
    } else if (st === 'waiting_aduana') {
      rect(g, x, y, w, h, Math.floor(clock / 350) % 2 ? C.red : C.yellow);
      rect(g, x + 11, y + 3, 2, 7, C.black);
      rect(g, x + 11, y + 12, 2, 2, C.black);
    } else if (st === 'orchestrating') {
      rect(g, x, y, w, h, C.blue);
      for (let i = 0; i < 5; i += 1) {
        const bar = 2 + (Math.floor((clock + seed) / 120 + i * 3) % 5) * 2;
        rect(g, x + 3 + i * 4, y + 14 - bar, 2, bar, C.green);
      }
      rect(g, x + 2, y + 14, 20, 1, C.white);
    } else {
      rect(g, x, y, w, h, C.black);
      rect(g, x + 2, y + 2, 5, 1, C.white);
    }
  }

  function drawMonitor(g, desk, st, clock, seed) {
    const x = desk.x0 + 44;
    const y = desk.deskRow * TILE - 14;
    rect(g, x, y, 28, 22, C.black);
    rect(g, x + 8, y + 22, 12, 2, C.black);
    drawScreen(g, x + 2, y + 2, st, clock, seed);
  }

  function drawAntenna(g, desk, clock) {
    const x = desk.x0 + 88;
    const top = desk.seatRow * TILE - 10;
    rect(g, x, top + 4, 2, 22, C.black);
    rect(g, x - 1, top, 4, 4, Math.floor(clock / 500) % 2 ? C.red : C.yellow);
    const phase = Math.floor(clock / 300) % 2;
    rect(g, x - 4, top + 1, 2, 1, C.black);
    rect(g, x + 4, top + 1, 2, 1, C.black);
    if (phase) {
      rect(g, x - 7, top - 1, 2, 1, C.black);
      rect(g, x + 7, top - 1, 2, 1, C.black);
      rect(g, x - 8, top + 2, 1, 1, C.black);
      rect(g, x + 9, top + 2, 1, 1, C.black);
    }
  }

  function drawBoard(g, counts) {
    drawText(g, 'OFICINA AGENT-BRIDGE', 14, 8, C.yellow);
    drawText(g, 'MOTOR PIXEL ART · P1-02', 14, 22, C.white);
    drawText(g, 'SESIONES HABILITADAS', 14, 36, C.white);

    const bx = 168;
    const by = 8;
    const bw = 484;
    const bh = 48;
    rect(g, bx, by, bw, bh, C.white);
    frame(g, bx, by, bw, bh, counts.blocked > 0 ? C.red : C.black, counts.blocked > 0 ? 4 : 2);
    if (counts.blocked > 0) {
      rect(g, bx, by, bw, 14, C.red);
      drawText(g, `ALERTA ARRANQUE BLOQUEADO: ${counts.blocked}`, bx + 8, by + 3, C.white);
    } else {
      drawText(g, 'PIZARRA DE ESTADO', bx + 8, by + 4, C.black);
    }

    const metrics = [
      { color: 'green', label: 'TRABAJANDO', value: counts.working },
      { color: 'yellow', label: 'ADUANA', value: counts.aduana },
      { color: 'blue', label: 'MANDO', value: counts.mando },
      { color: 'white', label: 'INACTIVOS', value: counts.idle },
      { color: 'purple', label: 'SUBAGENTES', value: counts.subs },
    ];
    let x = bx + 8;
    const y = by + 22;
    for (const metric of metrics) {
      rect(g, x, y + 1, 9, 9, C[metric.color]);
      frame(g, x, y + 1, 9, 9, C.black, 1);
      const label = `${metric.label} ${metric.value}`;
      drawText(g, label, x + 12, y, C.black);
      x += 12 + textWidth(label) + 8;
    }

    // Ventana decorativa.
    rect(g, 672, 12, 46, 36, C.white);
    rect(g, 674, 14, 42, 32, C.blue);
    rect(g, 694, 14, 2, 32, C.black);
    rect(g, 674, 29, 42, 2, C.black);
  }

  function drawElevatorLight(g) {
    const ey = (state.layout.doorRow - 2) * TILE;
    const on = state.clock < state.doorFlash;
    rect(g, 40, ey + 5, 4, 4, on ? C.yellow : C.black);
    rect(g, 40, ey + 5, 4, 1, C.black);
  }

  function drawSteam(g, clock) {
    const piece = state.layout.lounge.furniture[0];
    const x = piece.c0 * TILE + 34;
    const y = piece.r0 * TILE;
    const phase = Math.floor(clock / 260) % 3;
    for (let i = 0; i < 3; i += 1) {
      const lift = (phase + i) % 3;
      rect(g, x + i * 3 + (lift === 1 ? 1 : 0), y - 4 - lift * 3, 1, 2, C.black);
    }
  }

  function poseFor(agent, clock) {
    if (agent.mode === 'walk') return Math.floor((clock + agent.seed) / 150) % 2 ? 'walk1' : 'walk2';
    if (agent.mode === 'seated') {
      const st = stateOf(agent);
      if (st === 'typing' || st === 'running_cmd' || st === 'orchestrating') {
        return Math.floor((clock + agent.seed) / 120) % 2 ? 'type1' : 'type2';
      }
      if (st === 'reading') return Math.floor((clock + agent.seed) / 420) % 2 ? 'read1' : 'read2';
      if (st === 'blocked_startup' || st === 'waiting_aduana') {
        return Math.floor((clock + agent.seed) / 300) % 2 ? 'alert1' : 'alert2';
      }
      return 'stand';
    }
    if (agent.kind === 'sub') return 'stand';
    return Math.floor((clock + agent.seed) / 2600) % 2 ? 'sip' : 'stand';
  }

  function headModeFor(agent, clock) {
    const st = agent.mode === 'seated' ? stateOf(agent) : '';
    if (st === 'reading' && agent.animal !== 'bot') return 'down';
    if ((clock + agent.seed) % 3600 < 150) return 'blink';
    return 'normal';
  }

  function drawAgent(g, agent, clock) {
    const pose = poseFor(agent, clock);
    const mode = headModeFor(agent, clock);
    drawSprite(g, agent.animal, pose, mode, agent.px.x, agent.px.y);
  }

  function drawBubble(g, agent) {
    const bubble = agent.bubble;
    if (!bubble || state.clock > bubble.until) return null;
    const text = fitText(bubble.text, 26);
    if (!text) return null;
    const w = textWidth(text) + 8;
    const h = 13;
    const cx = agent.px.x + 8;
    let x = Math.round(cx - w / 2);
    x = Math.max(2, Math.min(state.layout.width - w - 2, x));
    const y = Math.max(2, agent.px.y - h - 5);
    const bg = bubble.style === 'alert' ? C.yellow : C.white;
    rect(g, x, y, w, h, C.black);
    rect(g, x + 1, y + 1, w - 2, h - 2, bg);
    drawText(g, text, x + 4, y + 2, C.black);
    const tail = Math.max(x + 3, Math.min(x + w - 6, Math.round(cx) - 1));
    rect(g, tail, y + h, 3, 2, C.black);
    rect(g, tail + 1, y + h + 2, 1, 1, C.black);
    rect(g, tail + 1, y + h - 1, 1, 2, bg);
    return y;
  }

  function drawAlertBadge(g, agent, clock, topY) {
    const bounce = Math.round(Math.abs(((clock + agent.seed) / 70) % 8) - 4);
    const fill = Math.floor((clock + agent.seed) / 350) % 2 ? C.red : C.yellow;
    const x = agent.px.x + 3;
    const base = topY === null ? agent.px.y : topY;
    const y = Math.max(1, base - 15 - bounce);
    rect(g, x, y, 11, 13, C.black);
    rect(g, x + 1, y + 1, 9, 11, fill);
    drawText(g, '!', x + 3, y + 2, fill === C.red ? C.white : C.black);
  }

  function drawPendingBadge(g, desk, count) {
    if (!count) return;
    const x = desk.x0 + 74;
    const y = desk.kind === 'station' ? desk.seatRow * TILE + 2 : desk.seatRow * TILE + 1;
    rect(g, x, y, 20, 13, C.black);
    rect(g, x + 1, y + 1, 18, 11, C.red);
    drawText(g, `!${count}`, x + 2, y + 2, C.white, 3);
  }

  function boundsForDesk(desk) {
    return { x: desk.x0, y: desk.seatRow * TILE, w: CUBICLE_COLS * TILE, h: 3 * TILE };
  }

  function draw() {
    const layout = state.layout;
    if (!layout) return;
    ensureLayers();

    const width = layout.width * state.scale;
    const height = layout.height * state.scale;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const g = ctx;
    g.setTransform(state.scale, 0, 0, state.scale, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(state.layerA, 0, 0);

    const clock = state.clock;
    const counts = { working: 0, aduana: 0, mando: 0, idle: 0, subs: 0, blocked: 0 };
    for (const agent of agents.values()) {
      if (agent.kind === 'sub') {
        counts.subs += 1;
        continue;
      }
      const st = stateOf(agent);
      if (st === 'blocked_startup') counts.blocked += 1;
      else if (st === 'waiting_aduana') counts.aduana += 1;
      else if (st === 'orchestrating') counts.mando += 1;
      else if (st === 'idle') counts.idle += 1;
      else counts.working += 1;
    }
    drawBoard(g, counts);
    drawElevatorLight(g);

    if (layout.desks.size === 0) {
      const x = AREA_COL0 * TILE + 8;
      const y = layout.bandStart * TILE + 8;
      drawText(g, 'SIN SESIONES HABILITADAS', x, y, C.black);
      drawText(g, 'HABILITA UNA DESDE DESCUBIERTAS EN LA ADUANA', x, y + 14, C.black);
    }

    // Personajes sentados (detrás del escritorio).
    for (const agent of agents.values()) {
      if (agent.mode === 'seated') drawAgent(g, agent, clock);
    }

    g.drawImage(state.layerB, 0, 0);
    drawSteam(g, clock);

    // Monitores, antenas y placas de pendientes (conteo preagregado por app.js).
    const pendingBySession = deps.getPendingCounts ? deps.getPendingCounts() : null;
    for (const desk of layout.desks.values()) {
      const agent = agents.get(desk.id);
      const st = agent ? stateOf(agent) : 'idle';
      const seated = agent && agent.mode === 'seated';
      drawMonitor(g, desk, seated ? st : 'idle', clock, desk.col * 31);
      if (desk.kind === 'station') drawAntenna(g, desk, clock);
      drawPendingBadge(g, desk, pendingBySession ? pendingBySession.get(desk.id) || 0 : 0);
    }

    // Personajes caminando o de pie + subagentes.
    state.hits = [];
    for (const desk of layout.desks.values()) {
      const box = boundsForDesk(desk);
      state.hits.push({ id: desk.id, kind: 'desk', ...box });
    }
    for (const agent of agents.values()) {
      if (agent.mode === 'seated') {
        state.hits.push({ id: agent.id, kind: agent.kind, x: agent.px.x, y: agent.px.y, w: TILE, h: TILE });
        continue;
      }
      drawAgent(g, agent, clock);
      state.hits.push({ id: agent.id, kind: agent.kind, x: agent.px.x, y: agent.px.y, w: TILE, h: TILE });
    }

    for (const agent of agents.values()) {
      const st = stateOf(agent);
      const top = drawBubble(g, agent);
      if ((st === 'waiting_aduana' || st === 'blocked_startup') && !agent.leaving) {
        drawAlertBadge(g, agent, clock, top);
      }
    }

    // Resaltados de hover y selección.
    const selectedId = deps.getSelectedId ? deps.getSelectedId() : null;
    for (const id of [state.hoverId, selectedId]) {
      if (!id) continue;
      const hit = state.hits.find((item) => item.id === id);
      if (!hit) continue;
      const isSelected = id === selectedId;
      const pad = isSelected ? 2 : 1;
      frame(g, hit.x - pad, hit.y - pad, hit.w + pad * 2, hit.h + pad * 2, C.black, 1);
      frame(g, hit.x, hit.y, hit.w, hit.h, C.yellow, 2);
    }

    state.dirty = false;
  }

  function applyZoom() {
    const layout = state.layout;
    if (!layout) return;
    let scale = 1;
    if (state.zoomMode === 'fit') {
      const wrap = canvas.parentElement;
      const availW = wrap ? Math.max(200, wrap.clientWidth - 36) : layout.width;
      const availH = Math.max(200, window.innerHeight - 220);
      scale = Math.floor(Math.min(availW / layout.width, availH / layout.height));
    } else {
      scale = Number(state.zoomMode) || 1;
    }
    state.scale = Math.max(1, Math.min(4, scale || 1));
    state.dirty = true;
  }

  return { draw, applyZoom };
}
