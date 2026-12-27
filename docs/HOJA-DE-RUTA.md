# Hoja de Ruta — `bridge-agentes` (Aduana HITL + Oficina Pixel)

**Repositorio:** `C:\Users\<TU_USUARIO>\Proyectos\bridge-agentes`  
**Rama base:** `develop` (sin `push` salvo orden expresa)  
**Motores de desarrollo:** Grok Build (`grok-4.7-xhigh`) + OpenCode Go (sin consumir cuota de Claude Code)  
**Regla obligatoria para todos los ejecutores/subagentes:** guardar `.agents/senales/<ID>.done` (`<= 15` líneas: rama, commits, resultado de pruebas, desviaciones y dudas) y cerrar imprimiendo exactamente `Listo <ID>`.

## Contrato de paquetes JSON en Google Drive (`C:\Users\<TU_USUARIO>\GoogleDrive\bridge\`)

Para que el servidor local no confunda un mensaje normal con una orden de abrir una sesión nueva desde Gemini Neon, se usan prefijos de archivo y un campo `kind` explícito:

- **Mensaje normal (`outbox/msg-<ID>.json`):** `"kind": "message.send"` — entra a la aduana con texto y adjuntos; al aprobarse, escribe adjuntos en el repo (si `writeToRepoFirst: true`) e inyecta el prompt en la terminal viva destino.
- **Orden de crear sesión (`outbox/cmd-session-<ID>.json`):** `"kind": "session.spawn"` — también se detiene en la aduana para aprobación humana. Trae `tool`, `model` (Model ID exacto de CLI), `role`, `phase`, `repo`, `animal` y `initialPrompt` opcional. Al aprobarse, el puente lanza la terminal viva en WezTerm con el comando exacto y registra la sesión en `data/sessions.json`.
- **Salida hacia Neon (`inbox/msg-<ID>.json`):** al aprobar un mensaje cuyo destino es `NEON-ORQ`, el servidor guarda el JSON en `inbox/` y envía un correo ping de 1 línea a Gmail con la etiqueta única de sesión (ej. `[BRIDGE-P0-BRIDGE]`) para disparar automáticamente la sesión de Gemini Neon.

---

## Resumen de Fases (`3 fases · 7 lotes totales`)

| Fase | Objetivo | Lotes | Cierre / Juez |
|---|---|---|---|
| **P0** | Núcleo de Aduana bidireccional, UI base 90° y despacho real (WezTerm + Drive + Gmail + `session.spawn`) | `P0-01`, `P0-02`, `P0-03` | 1 juez al cierre (`opencode-go/kimi-k3.1-pro`) |
| **P1** | Telemetría en vivo de sesiones + Oficina Pixel Art estilo `pixel-agents` | `P1-01`, `P1-02` | 1 juez al cierre (`opencode-go/kimi-k3.1-pro`) |
| **P2** | Servidor MCP local para agentes + historial buscable y estabilización Windows | `P2-01`, `P2-02` | 1 juez al cierre (`opencode-go/kimi-k3.1-pro`) |

---

## Fase P0 — Núcleo de Aduana, UI Base y Despacho Real

### `P0-01` · Backend local, watcher de Drive y API/WebSocket *(EN CURSO)*
- **Ejecutor:** Grok Build (`grok-4.7-xhigh`)
- **Rama:** `ft/P0-01`
- **Alcance:** Servidor Node.js en `localhost:4310`, lectura de metadatos en `C:\Users\<TU_USUARIO>\.claude\projects`, registro en `data/sessions.json`, watcher de `outbox/*.json` en Drive, cola `data/queue.json`, API REST + WebSocket (`ws`), adaptador `src/dispatcher.js` y pruebas base con `node --test`.
- **Señal esperada:** `.agents/senales/P0-01.done` + `Listo P0-01`

### `P0-02` · Frontend Aduana 90° conectado a la API y WebSocket
- **Ejecutor:** OpenCode Go (`opencode-go/minimax-m4`)
- **Rama:** `ft/P0-02`
- **Alcance:** Construir `public/` fiel a `docs/referencia-ui.html` (cero `border-radius`, cero degradados, cero sombras, colores puros, fuente `Monaco`). Conectar sesiones, roles, modal `+ SESIÓN` con selector de Model ID exacto de CLI, cola bidireccional de aduana (incluyendo vista para aprobar órdenes `session.spawn` enviadas por Neon), editor de mensaje y adjuntos de texto.
- **Señal esperada:** `.agents/senales/P0-02.done` + `Listo P0-02`

### `P0-03` · Despacho real: WezTerm vivo + `session.spawn` + Ping Gmail
- **Ejecutor:** OpenCode Go (`opencode-go/deepseek-v4.1-flash`)
- **Rama:** `ft/P0-03`
- **Alcance:**
  1. Completar `src/dispatcher.js` para inyectar texto en paneles vivos de WezTerm (`wezterm cli send-text --pane-id <id>`) y lanzar nuevas sesiones aprobadas (`cmd-session-*.json` con `"kind": "session.spawn"`) vía `wezterm cli spawn --cwd <repo> -- <cmd>` guardando el `pane_id` en `data/sessions.json`.
  2. Escribir adjuntos embebidos en el repo destino cuando `writeToRepoFirst: true` antes de inyectar el prompt corto.
  3. Enviar correo ping por SMTP (contraseña de aplicación de Gmail en `.env`) con etiqueta única por sesión en el asunto cada vez que se aprueba un paquete hacia `NEON-ORQ`.
  4. Pruebas unitarias con mocks de WezTerm y SMTP.
- **Señal esperada:** `.agents/senales/P0-03.done` + `Listo P0-03`

---

## Fase P1 — Oficina Pixel Art estilo `pixel-agents` y Telemetría Viva

### `P1-01` · Observador de actividad en vivo (JSONL + eventos de aduana)
- **Ejecutor:** OpenCode Go (`opencode-go/deepseek-v4.1-flash`)
- **Rama:** `ft/P1-01`
- **Alcance:** Módulo `src/telemetry.js` que observa sin modificar los archivos `.jsonl` recientes en `C:\Users\<TU_USUARIO>\.claude\projects` (y registros de OpenCode/Grok Build + eventos del puente) para inferir estado en vivo de cada sesión (`idle`, `typing`, `reading`, `running_cmd`, `waiting_aduana`), herramienta actual y relación padre/hijo (subagentes vinculados a su jefe), emitiendo actualizaciones por WebSocket.
- **Señal esperada:** `.agents/senales/P1-01.done` + `Listo P1-01`

### `P1-02` · Motor visual de Oficina Pixel Art (inspirado en `pixel-agents`)
- **Ejecutor:** OpenCode Go (`opencode-go/minimax-m4`)
- **Rama:** `ft/P1-02`
- **Alcance:** Reemplazar la vista preliminar de oficina por un escenario *pixel art* completo en `<canvas>` (`image-rendering: pixelated`) adaptado a la estética 90°/colores puros del panel:
  - Mapa de oficina en cuadrícula con pisos, paredes, escritorios agrupados por repositorio/fase, estación de café y muebles en *pixel art*.
  - Personajes/animalitos con máquina de estados (`idle → walk → sit → type/read/wait`), pathfinding simple en cuadrícula para caminar a su escritorio o zona de descanso, globos de texto con la herramienta actual (`Editando...`, `Leyendo...`, `! Aduana`) y subagentes entrando y parándose junto al escritorio de su jefe.
  - Clic en cualquier personaje abre su ficha viva (Model ID, terminal, actividad, contexto/estado) y salta a sus mensajes en la aduana.
- **Señal esperada:** `.agents/senales/P1-02.done` + `Listo P1-02`

---

## Fase P2 — Servidor MCP para Agentes y Estabilización Windows

### `P2-01` · Servidor MCP local (`bridge-mcp`)
- **Ejecutor:** Grok Build (`grok-4.7-xhigh`)
- **Rama:** `ft/P2-01`
- **Alcance:** Pequeño servidor del Protocolo de Contexto de Modelo (MCP) en `mcp/server.js` (transporte `stdio`) conectable desde Claude Code, OpenCode y Grok Build, con 3 herramientas: `bridge_send_message`, `bridge_request_session` y `bridge_check_inbox`, que envían directo a `http://localhost:4310/api/messages` quedando todo retenido en la aduana humana.
- **Señal esperada:** `.agents/senales/P2-01.done` + `Listo P2-01`

### `P2-02` · Historial buscable, resiliencia y pruebas E2E en Windows
- **Ejecutor:** OpenCode Go (`opencode-go/glm-5.3` o `opencode-go/deepseek-v4.1-flash`)
- **Rama:** `ft/P2-02`
- **Alcance:** Búsqueda y filtrado del historial en `data/queue.json`, archivado automático de `processed/`, reconexión resiliente de WebSocket y watcher ante bloqueos de archivos de Google Drive en Windows, más pruebas de integración punta a punta.
- **Señal esperada:** `.agents/senales/P2-02.done` + `Listo P2-02`
