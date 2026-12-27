// P1-03 · CONTROLADOR DE LA OFICINA PIXEL: estado en vivo, movimiento, zoom/pausa y ficha.
import { SPECIES } from './office/sprites.js';
import { BUBBLE_MS, COLS, CORRIDOR_L, REPO_COLORS, SEAT_DROP, SPEED, TILE } from './office/layout.js';
import { buildLayout, findPath, isOrchestrator } from './office/layout.js';
import { createRenderer } from './office/renderer.js';
import { createLifecycle } from './office/lifecycle.js';

const STATE_LABEL = {
  typing: 'TECLEANDO',
  reading: 'LEYENDO',
  running_cmd: 'EJECUTANDO',
  waiting_aduana: 'ADUANA',
  orchestrating: 'ORQUESTANDO',
  blocked_startup: 'ARRANQUE BLOQUEADO',
  idle: 'SIN ACTIVIDAD',
  seated_idle: 'EN ESPERA',
};

export function createOffice(canvas, deps) {
  const ctx = canvas.getContext('2d');
  const agents = new Map();
  const repoColors = new Map();

  const state = {
    layout: null,
    layoutSig: '',
    layerA: null,
    layerB: null,
    hits: [],
    hoverId: null,
    zoomMode: 'fit',
    scale: 1,
    paused: false,
    clock: 0,
    lastTs: 0,
    raf: 0,
    running: false,
    dirty: true,
    doorFlash: -1,
    seed: 1,
    watchdog: 0,
    lastFrameAt: 0,
  };

  const getSessions = () => (typeof deps.getSessions === 'function' ? deps.getSessions() : []) || [];
  const getTelemetry = () => (typeof deps.getTelemetry === 'function' ? deps.getTelemetry() : new Map());
  const renderer = createRenderer({ canvas, ctx, state, agents, deps, stateOf });
  const lifecycle = createLifecycle({ state, draw: renderer.draw, advance });

  function colorForRepo(key) {
    if (!repoColors.has(key)) repoColors.set(key, REPO_COLORS[repoColors.size % REPO_COLORS.length]);
    return repoColors.get(key);
  }

  function stateOf(agent) {
    const stored = String(agent.session?.state || 'idle');
    // P3-05: un bloqueo de arranque no se tapa con la telemetría en vivo.
    if (stored === 'blocked_startup') return 'blocked_startup';
    if (agent.tele?.state) return agent.tele.state;
    if (stored === 'working') return 'typing';
    if (stored === 'waiting') return 'seated_idle';
    if (stored === 'orchestrating') return 'orchestrating';
    return 'idle';
  }

  function tileOf(px) {
    return {
      c: Math.max(0, Math.min(COLS - 1, Math.round(px.x / TILE))),
      r: Math.max(0, Math.round(px.y / TILE)),
    };
  }

  function spawnAgent(id, kind, session, parentId) {
    const door = state.layout.door;
    state.seed += 1;
    const agent = {
      id,
      kind,
      parentId,
      session,
      tele: null,
      animal: SPECIES[session?.animal] ? session.animal : 'cat',
      px: { x: door.c * TILE, y: door.r * TILE },
      mode: 'walk',
      path: [],
      goal: null,
      desk: null,
      loungeTile: null,
      slotTile: null,
      leaving: false,
      gone: false,
      bubble: null,
      bubbleSig: '',
      seed: state.seed * 977,
    };
    agents.set(id, agent);
    state.doorFlash = state.clock + 700;
    return agent;
  }

  function assignSpots() {
    const layout = state.layout;
    const takenLounge = new Set();
    const takenSlots = new Set();
    for (const agent of agents.values()) {
      if (agent.kind === 'sub') continue;
      if (agent.loungeTile) takenLounge.add(`${agent.loungeTile.c},${agent.loungeTile.r}`);
    }
    for (const agent of agents.values()) {
      if (agent.kind !== 'sub') continue;
      if (agent.slotTile) takenSlots.add(`${agent.slotTile.c},${agent.slotTile.r}`);
    }

    for (const agent of agents.values()) {
      if (agent.kind === 'sub') continue;
      const valid =
        agent.loungeTile &&
        layout.grid[agent.loungeTile.r * COLS + agent.loungeTile.c] === 0 &&
        layout.lounge.spots.some((s) => s.c === agent.loungeTile.c && s.r === agent.loungeTile.r);
      if (!valid) {
        const spot = layout.lounge.spots.find((s) => !takenLounge.has(`${s.c},${s.r}`));
        agent.loungeTile = spot ? { c: spot.c, r: spot.r } : { c: CORRIDOR_L, r: layout.lounge.row0 };
        takenLounge.add(`${agent.loungeTile.c},${agent.loungeTile.r}`);
      }
    }

    for (const agent of agents.values()) {
      if (agent.kind !== 'sub') continue;
      const parentDesk = layout.desks.get(agent.parentId);
      if (!parentDesk) {
        // El jefe ya no está en el tablero: el subagente se retira por el acceso.
        agent.slotTile = null;
        agent.leaving = true;
        continue;
      }
      const valid =
        agent.slotTile && parentDesk.slots.some((s) => s.c === agent.slotTile.c && s.r === agent.slotTile.r);
      if (!valid) {
        const slot = parentDesk.slots.find((s) => !takenSlots.has(`${s.c},${s.r}`));
        if (slot) {
          agent.slotTile = { c: slot.c, r: slot.r };
          takenSlots.add(`${slot.c},${slot.r}`);
        }
      }
    }
  }

  function sync() {
    const sessions = getSessions();
    const tele = getTelemetry();
    const items = sessions
      .filter((session) => session && typeof session.id === 'string')
      .map((session) => ({
        id: session.id,
        session,
        orchestrator: isOrchestrator(session, tele.get ? tele.get(session.id) : null),
      }));

    const sig = JSON.stringify(items.map((item) => [item.id, item.session.repo || '', item.orchestrator ? 1 : 0]));
    if (sig !== state.layoutSig) {
      state.layout = buildLayout(items, colorForRepo);
      state.layoutSig = sig;
      state.layerA = null;
      state.layerB = null;
    }

    const sessionsById = new Map(items.map((item) => [item.id, item.session]));
    const alive = new Set();

    for (const item of items) {
      alive.add(item.id);
      let agent = agents.get(item.id);
      if (!agent) agent = spawnAgent(item.id, 'agent', item.session, null);
      agent.session = item.session;
      agent.animal = SPECIES[item.session.animal] ? item.session.animal : 'cat';
      agent.tele = tele.get ? tele.get(item.id) || null : null;
      agent.desk = state.layout.desks.get(item.id) || null;
      agent.leaving = false;
    }

    const subs = [];
    if (tele && typeof tele.forEach === 'function') {
      tele.forEach((entry) => {
        if (entry && entry.parentSessionId) subs.push(entry);
      });
    }
    for (const entry of subs) {
      // P3-08 · si el jefe no está en el tablero (archivado o apagado), sus
      // subagentes tampoco entran a la oficina.
      if (!sessionsById.has(entry.parentSessionId)) continue;
      const id = entry.sessionId;
      alive.add(id);
      let agent = agents.get(id);
      if (!agent) {
        agent = spawnAgent(id, 'sub', sessionsById.get(entry.parentSessionId) || null, entry.parentSessionId);
        agent.animal = 'bot';
      }
      agent.tele = entry;
      agent.session = sessionsById.get(entry.parentSessionId) || agent.session;
      agent.leaving = false;
    }

    for (const agent of agents.values()) {
      if (alive.has(agent.id)) continue;
      agent.leaving = true;
      agent.tele = null;
    }

    assignSpots();

    for (const agent of agents.values()) {
      const st = agent.leaving ? 'leaving' : stateOf(agent);
      const sig2 = `${st}|${agent.tele?.currentTool || ''}|${agent.tele?.activityText || ''}`;
      if (sig2 === agent.bubbleSig) continue;
      agent.bubbleSig = sig2;
      if (st === 'blocked_startup') {
        agent.bubble = { text: 'ARRANQUE BLOQUEADO · MIRA LA ADUANA', until: Infinity, style: 'alert' };
      } else if (st === 'waiting_aduana') {
        agent.bubble = { text: 'APRUEBA EN ADUANA', until: Infinity, style: 'alert' };
      } else if (st === 'idle' || st === 'leaving' || st === 'seated_idle') {
        agent.bubble = null;
      } else {
        const text = agent.tele?.activityText || agent.tele?.currentTool || STATE_LABEL[st] || '';
        agent.bubble = text ? { text, until: state.clock + BUBBLE_MS, style: 'info' } : null;
      }
    }

    state.dirty = true;
  }

  function goalFor(agent) {
    const layout = state.layout;
    if (agent.leaving) {
      return { key: `door:${layout.door.c}:${layout.door.r}`, kind: 'door', tile: layout.door };
    }
    if (agent.kind === 'sub') {
      const slot = agent.slotTile;
      if (!slot) return null;
      return { key: `slot:${slot.c}:${slot.r}`, kind: 'stand', tile: slot };
    }
    const st = stateOf(agent);
    if (st === 'idle' || !agent.desk) {
      const tile = agent.loungeTile;
      if (!tile) return null;
      return { key: `lounge:${tile.c}:${tile.r}`, kind: 'stand', tile };
    }
    const desk = agent.desk;
    if (!desk) return null;
    return {
      key: `seat:${desk.id}:${desk.col}:${desk.seatRow}`,
      kind: 'seat',
      tile: desk.approach,
      seat: desk.seat,
      desk,
    };
  }

  function arrive(agent, goal) {
    if (goal.kind === 'seat') {
      agent.mode = 'seated';
      agent.desk = goal.desk;
      agent.px.x = goal.seat.c * TILE;
      agent.px.y = goal.seat.r * TILE + SEAT_DROP;
    } else if (goal.kind === 'door') {
      agent.gone = true;
      state.doorFlash = state.clock + 700;
    } else {
      agent.mode = 'standing';
    }
  }

  function updateAgent(agent, dt) {
    const goal = goalFor(agent);
    if (!goal) return;
    if (!agent.goal || agent.goal.key !== goal.key) {
      agent.goal = goal;
      let path;
      if (agent.mode === 'seated' && agent.desk) {
        const rest = findPath(state.layout.grid, agent.desk.approach, goal.tile);
        path = rest ? [agent.desk.approach, ...rest] : null;
      } else {
        path = findPath(state.layout.grid, tileOf(agent.px), goal.tile);
      }
      if (path === null) {
        const tile = goal.kind === 'seat' ? goal.seat : goal.tile;
        agent.px.x = tile.c * TILE;
        agent.px.y = tile.r * TILE;
        agent.path = [];
        arrive(agent, goal);
        return;
      }
      if (goal.kind === 'seat') path.push(goal.seat);
      agent.path = path;
      agent.mode = 'walk';
    }

    if (agent.mode !== 'walk') return;
    if (!agent.path.length) {
      arrive(agent, goal);
      return;
    }
    const next = agent.path[0];
    const tx = next.c * TILE;
    const ty = next.r * TILE;
    const dx = tx - agent.px.x;
    const dy = ty - agent.px.y;
    const step = Math.max(1, Math.round(SPEED * dt));
    if (Math.abs(dx) + Math.abs(dy) <= step) {
      agent.px.x = tx;
      agent.px.y = ty;
      agent.path.shift();
      if (!agent.path.length) arrive(agent, goal);
      return;
    }
    if (dx !== 0) agent.px.x += Math.sign(dx) * step;
    else agent.px.y += Math.sign(dy) * step;
  }

  function update(dt) {
    for (const agent of agents.values()) updateAgent(agent, dt);
    for (const [id, agent] of agents) if (agent.gone) agents.delete(id);
  }

  function hitAt(event) {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    const x = ((event.clientX - box.left) * canvas.width) / box.width / state.scale;
    const y = ((event.clientY - box.top) * canvas.height) / box.height / state.scale;
    const inside = (hit) => x >= hit.x && x <= hit.x + hit.w && y >= hit.y && y <= hit.y + hit.h;
    for (let i = state.hits.length - 1; i >= 0; i -= 1) {
      const hit = state.hits[i];
      if (hit.kind !== 'desk' && inside(hit)) return hit.id;
    }
    const desk = state.hits.find((hit) => hit.kind === 'desk' && inside(hit));
    return desk ? desk.id : null;
  }

  canvas.addEventListener('mousemove', (event) => {
    const id = hitAt(event);
    if (id !== state.hoverId) {
      state.hoverId = id;
      lifecycle.requestDraw();
    }
    canvas.style.cursor = id ? 'pointer' : 'default';
  });

  canvas.addEventListener('mouseleave', () => {
    if (state.hoverId) {
      state.hoverId = null;
      lifecycle.requestDraw();
    }
  });

  canvas.addEventListener('click', (event) => {
    const id = hitAt(event);
    if (!id) return;
    if (typeof deps.onSelect === 'function') deps.onSelect(id);
    lifecycle.requestDraw();
  });

  function advance(dt, shouldDraw) {
    if (!state.paused) {
      state.clock += dt * 1000;
      update(dt);
    }
    if (shouldDraw && (!state.paused || state.dirty)) renderer.draw();
  }

  window.addEventListener('resize', () => {
    if (state.zoomMode === 'fit') {
      renderer.applyZoom();
      lifecycle.requestDraw();
    }
  });

  return {
    draw: renderer.draw,
    sync,
    start() {
      sync();
      renderer.applyZoom();
      lifecycle.start();
    },
    stop() {
      lifecycle.stop();
    },
    setZoom(mode) {
      state.zoomMode = String(mode);
      renderer.applyZoom();
      renderer.draw();
    },
    getZoom() {
      return state.zoomMode;
    },
    setPaused(value) {
      return lifecycle.setPaused(value);
    },
    togglePause() {
      return lifecycle.togglePause();
    },
    isPaused() {
      return lifecycle.isPaused();
    },
    // Instantánea de depuración: posiciones y estados reales de cada personaje.
    snapshot() {
      return {
        scale: state.scale,
        zoom: state.zoomMode,
        paused: state.paused,
        clock: Math.round(state.clock),
        rows: state.layout ? state.layout.rows : 0,
        agents: [...agents.values()].map((agent) => ({
          id: agent.id,
          kind: agent.kind,
          mode: agent.mode,
          tile: tileOf(agent.px),
          px: { ...agent.px },
          goal: agent.goal ? agent.goal.key : null,
          state: agent.leaving ? 'leaving' : stateOf(agent),
        })),
      };
    },
  };
}
