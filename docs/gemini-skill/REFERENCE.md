# Referencia extendida · `bridge-agents` para Gemini

Material de consulta que complementa [`SKILL.md`](SKILL.md): catálogo completo de modelos/efforts, ejemplos JSON completos de los archivos de `inbox/` y `status.json`, referencia de API/WebSocket y variables de entorno. La fuente de verdad del código es el repositorio (`configs/models.json`, `configs/config.js`, `src/`, `middlewares/`).

---

## 1. Catálogo completo de modelos (`configs/models.json`)

`session.spawn` y `PATCH /api/sessions/:id` validan `tool` y `model` contra este catálogo. La fuente autoritativa es el archivo local `configs/models.json` del repositorio; si el repo cambia, esta tabla puede quedar desactualizada. Un valor vacío (`""`) en `efforts` significa "sin effort explícito".

| Tool (clave exacta) | Model ID exacto | `efforts` válidos | `defaultEffort` |
|---|---|---|---|
| `OpenCode Go` | `opencode-go/minimax-m4` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/kimi-k3.1-pro` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/kimi-k3.2-flash` | `low`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/glm-5.4` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/deepseek-v4.1-flash` | `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/muse-ember-1.1` | `""`, `low`, `medium`, `high`, `max` | `max` |
| `OpenCode Go` | `opencode-go/glm-5.3` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/claude-haiku-5.5` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/qwen3.8-flash` | `""`, `low`, `medium`, `high`, `max` | `""` |
| `OpenCode Go` | `opencode-go/hy4-flash` | `""`, `low`, `high` | `high` |
| `OpenCode Go` | `opencode-go/beam-contributor` | `""`, `low`, `medium`, `high`, `max` | `""` |
| `OpenCode Go` | `opencode-go/iceman-contributor-free` | `""`, `low`, `medium`, `high`, `max` | `""` |
| `OpenCode Go` | `opencode-go/muse-spark-1.3-contributor` | `low`, `medium`, `high`, `xhigh` | `high` |
| `OpenCode Go` | `opencode-go/subq-savant-1.5` | `low`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/subq-savant-1.4` | `low`, `high`, `max` | `high` |
| `OpenCode Go` | `opencode-go/subq-savant-1.4-free` | `""`, `low`, `medium`, `high` | `""` |
| `Grok Build` | `grok-4.7-xhigh` | `xhigh` | `xhigh` |
| `Grok Build` | `grok-4.7` | `""`, `low`, `medium`, `high`, `xhigh` | `high` |
| `Claude Code` | `claude-sonnet-5-6` | `""`, `low`, `medium`, `high` | `high` |
| `Claude Code` | `claude-opus-5-6` | `""`, `low`, `medium`, `high` | `high` |
| `Claude Code` | `claude-haiku-5-5` | `""`, `low`, `medium`, `high`, `max` | `high` |
| `Antigravity CLI` | `gemini-4-neon-high` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-neon-xhigh` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-neon-medium` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-neon-low` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-carbon-high` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-carbon-medium` | `""` | `""` |
| `Antigravity CLI` | `gemini-4-carbon-low` | `""` | `""` |
| `Antigravity CLI` | `gemini-helium-xhigh` | `""` | `""` |
| `Antigravity CLI` | `gemini-helium-high` | `""` | `""` |
| `Antigravity CLI` | `gemini-helium-medium` | `""` | `""` |
| `Antigravity CLI` | `gemini-helium-minimal` | `""` | `""` |
| `Antigravity CLI` | `gemini-helium-low` | `""` | `""` |
| `Antigravity CLI` | `claude-opus-5-6-high` | `""` | `""` |
| `Antigravity CLI` | `claude-opus-5-6-medium` | `""` | `""` |
| `Antigravity CLI` | `claude-opus-5-6-low` | `""` | `""` |
| `Antigravity CLI` | `claude-sonnet-5-6-high` | `""` | `""` |
| `Antigravity CLI` | `claude-sonnet-5-6-medium` | `""` | `""` |
| `Antigravity CLI` | `claude-sonnet-5-6-low` | `""` | `""` |
| `Antigravity CLI` | `gemini-pro-orchestrator-neon` | `""`, `low`, `medium`, `high`, `xhigh`, `max` | `""` |
| `Antigravity CLI` | `gemini-pro-orchestrator` | `""`, `low`, `medium`, `high`, `xhigh`, `max` | `""` |
| `Antigravity CLI` | `gemini-pro-orchestrator-argon` | `""`, `low`, `medium`, `high`, `xhigh`, `max` | `""` |
| `Cursor` | `gpt-6.3-astra-low` | `""` | `""` |
| `Cursor` | `gpt-6.3-astra-medium` | `""` | `""` |
| `Cursor` | `gpt-6.3-astra-high` | `""` | `""` |
| `Cursor` | `gpt-6.3-astra-xhigh` | `""` | `""` |
| `Cursor` | `gpt-6.3-astra-max` | `""` | `""` |
| `Cursor` | `gemini-helium-minimal` | `""` | `""` |
| `Cursor` | `gemini-helium-low` | `""` | `""` |
| `Cursor` | `gemini-helium-medium` | `""` | `""` |
| `Cursor` | `gemini-helium-high` | `""` | `""` |
| `Cursor` | `gemini-helium-xhigh` | `""` | `""` |
| `Gemini Neon` | `gemini-4-neon` | `""` | `""` |
| `OpenCode` | *(sin modelos en el catálogo)* | — | — |
| `Gemini` | *(sin modelos en el catálogo)* | — | — |

Notas:

- Si un modelo no existe en el catálogo, `session.spawn` falla con validación explícita. Las sesiones auto-descubiertas pueden tener IDs fuera del catálogo, pero no se usan para `session.spawn`.
- Binarios que arma el lanzador por tool: `opencode mini` (OpenCode/OpenCode Go), `grok` (Grok Build), `claude` (Claude Code), `agy` (Antigravity CLI, con `--dangerously-skip-permissions`), `cursor-agent` (Cursor, con `--force`), `gemini` (Gemini/Gemini Neon).
- En OpenCode/OpenCode Go el effort viaja como sufijo del Model ID (`modelo#effort`); en Claude Code, Grok Build y Antigravity se pasa como `--effort <valor>`.
- La terminal se abre con `wezterm cli spawn --cwd <repo> -- cmd.exe /k ...` en Windows, con respaldos `wezterm start`, `wt.exe` y `powershell.exe`.

---

## 2. Ejemplos JSON completos de `inbox/`

Los archivos los escribe el servidor; Gemini solo los lee.

### 2.1 `MSG-<id>.json` — mensaje aprobado hacia `NEON-ORQ`

```json
{
  "id": "msg-demo-001",
  "kind": "message.send",
  "project": "mi-proyecto",
  "phase": "P1",
  "dir": "out",
  "from": "OPENCODE-EJECUTOR",
  "to": "NEON-ORQ",
  "title": "Reporte de cierre",
  "body": "Texto del mensaje",
  "note": "",
  "writeToRepoFirst": false,
  "attachments": [{ "path": "docs/resultado.md", "content": "..." }],
  "approvedAt": "2026-01-01T12:00:00.000Z"
}
```

Puede incluir además `spawn`, `archive`, `cmd`, `batchId` y `urgent: true` si el mensaje original los tenía. `attachments` solo incluye los adjuntos con `included !== false`.

### 2.2 `MSG-RELAY-<id>.json` — paquete de relay en el proyecto destino

```json
{
  "id": "MSG-RELAY-demo-001",
  "originalId": "relay-demo-001",
  "kind": "neon.relay",
  "project": "proyecto-destino",
  "fromProject": "proyecto-origen",
  "dir": "in",
  "from": "NEON-ORQ",
  "to": "NEON-ORQ",
  "phase": "P0",
  "title": "Pasar hallazgos",
  "body": "Contenido...",
  "note": "",
  "urgent": false,
  "attachments": [],
  "approvedAt": "2026-01-01T12:00:00.000Z"
}
```

### 2.3 `RES-<id>.json` — resultado de `cmd.run`

```json
{
  "id": "RES-cmd-run-demo-001",
  "originalId": "cmd-run-demo-001",
  "kind": "cmd.run",
  "status": "completed",
  "project": "mi-proyecto",
  "from": "NEON-ORQ",
  "cwd": "~/Projects/mi-proyecto",
  "command": "git status --short",
  "exitCode": 0,
  "timedOut": false,
  "timeoutMs": 90000,
  "durationMs": 123,
  "stdout": " M archivo.txt\n",
  "stderr": "",
  "stdoutTruncated": false,
  "stderrTruncated": false,
  "finishedAt": "2026-01-01T12:00:00.000Z"
}
```

`status` es `completed` solo si `exitCode === 0` y no hubo timeout; si no, `failed`. Puede incluir `batchId`.

### 2.4 `RES-<id>.json` — resultado de `session.archive`

```json
{
  "id": "RES-archive-demo-001",
  "originalId": "archive-demo-001",
  "kind": "session.archive",
  "status": "completed",
  "archivedIds": ["OPENCODE-DEMO-01"],
  "skippedIds": [],
  "notFoundIds": [],
  "finishedAt": "2026-01-01T12:00:00.000Z"
}
```

`archivedIds`: sesiones archivadas; `skippedIds`: descubiertas que no se tocan; `notFoundIds`: IDs inexistentes. Puede incluir `batchId`.

### 2.5 `RET-<id>.json` — orden devuelta por el humano

```json
{
  "originalId": "msg-demo-001",
  "status": "returned",
  "title": "Título original",
  "note": "Nota humana explicando qué corregir",
  "returnedAt": "2026-01-01T12:00:00.000Z"
}
```

El asunto del ping es `[<TAG>] <project>/RET-<id>`. La nota humana es la acción a seguir; corrige y crea una orden nueva con otro ID.

### 2.6 `RET-startup-<sessionId>-<ts>.json` — arranque bloqueado en WezTerm

```json
{
  "id": "RET-startup-<sessionId>",
  "kind": "startup.blocked",
  "status": "blocked_startup",
  "blockType": "trust_prompt | pending_enter | cli_error | starting",
  "reason": "Motivo legible",
  "project": "mi-proyecto",
  "sessionId": "OPENCODE-DEMO-01",
  "paneId": "12",
  "tool": "OpenCode Go",
  "checks": [10000, 25000, 40000],
  "tail": ["últimas líneas limpias del pane"],
  "batchId": null,
  "urgent": true,
  "createdAt": "2026-01-01T12:00:00.000Z"
}
```

Se escribe cuando un `session.spawn`/`message.send` despachado a WezTerm no confirma trabajo tras `BRIDGE_STARTUP_CHECKS_MS` (10/25/40 s por defecto). Es urgente por diseño y no pasa por la barrera de lote. El humano puede revisar el pane en la UI (`GET /api/sessions/:id/pane`, modal PANE) y responder/teclear (`POST /api/sessions/:id/pane/input`).

### 2.7 `BATCH-<batchId>.json` — manifiesto de cierre de lote

```json
{
  "id": "BATCH-lote-demo",
  "kind": "batch.summary",
  "batchId": "lote-demo",
  "project": "mi-proyecto",
  "reason": "completed",
  "expected": 2,
  "receivedIds": ["RES-cmd-run-1", "RES-cmd-run-2"],
  "missingCount": 0,
  "items": [
    { "id": "RES-cmd-run-1", "from": "NEON-ORQ", "status": "approved", "exitCode": 0, "title": "..." }
  ],
  "openedAt": "2026-01-01T12:00:00.000Z",
  "flushedAt": "2026-01-01T12:05:00.000Z"
}
```

`reason` es `completed` o `timeout`. El ping asociado tiene asunto `[<TAG>] <project>/BATCH-<batchId>`.

### 2.8 `RET-failed-<stamp>.json` — archivo de `outbox/` inválido

```json
{
  "id": "RET-failed-1790000000000",
  "kind": "drive.failed",
  "status": "failed",
  "project": "mi-proyecto",
  "file": "msg-malo.json",
  "reason": "motivo del rechazo",
  "size": 123,
  "attempts": 2,
  "failedAt": "2026-01-01T12:00:00.000Z",
  "createdAt": "2026-01-01T12:00:00.000Z",
  "urgent": true
}
```

Al lado, en `failed/`, queda `<nombre>.error.json` con el detalle del rechazo.

### 2.9 `status.json` — estado del puente

```json
{
  "updatedAt": "2026-01-01T12:00:00.000Z",
  "dryRun": true,
  "triggerActive": true,
  "autoMode": true,
  "terminalBackend": "wezterm",
  "sessions": [
    {
      "id": "OPENCODE-DEMO-01",
      "project": "mi-proyecto",
      "tool": "OpenCode Go",
      "model": "opencode-go/deepseek-v4.1-flash",
      "effort": "high",
      "role": "EJECUTOR",
      "phase": "P2",
      "repo": "~/Projects/mi-proyecto",
      "terminal": "wezterm:pane:12",
      "state": "idle | waiting | working | orchestrating | reading | running_cmd | typing | waiting_aduana | blocked_startup",
      "activityText": "Actividad visible",
      "enabled": true,
      "ephemeral": true
    }
  ],
  "recentDispatches": [
    {
      "id": "msg-demo-001",
      "kind": "message.send",
      "to": "OPENCODE-DEMO-01",
      "ok": true,
      "dryRun": true,
      "backend": "wezterm",
      "paneId": "12",
      "error": null,
      "at": "2026-01-01T12:00:00.000Z"
    }
  ]
}
```

Las sesiones archivadas y los subagentes (`:sub:`) no aparecen en `status.json`.

---

## 3. API local y WebSocket (resumen)

El servidor escucha en `127.0.0.1:$PORT` (4310 por defecto). Las peticiones desde loopback local sin `X-Forwarded-For` externo pasan sin token. Si hay `BRIDGE_ACCESS_TOKEN`, las peticiones no locales deben enviar `X-Bridge-Token: <token>`, `Authorization: Bearer <token>` o la cookie `bridge_access` obtenida en `POST /access`. **Sin token, lo no local recibe 403** (fail-closed).

| Método y ruta | Qué hace |
|---|---|
| `GET /health` | Comprueba vida. |
| `GET /api/config` | Configuración no secreta: host, puerto, `driveDir`, `dataDir`, `outbox`, `inbox`, `dryRun`, `triggerActive`, `autoMode`, `projectsRoot`, `triggerTag`, catálogo `models` y `tools`. |
| `GET /api/telemetry` | Snapshot de telemetría en vivo (`sessions[]`). |
| `POST /api/trigger/toggle` | Pausa/activa los pings de Gmail. |
| `POST /api/auto-mode/toggle` | Alterna modo AUTO/MANUAL en caliente. |
| `GET /api/sessions?includeDisabled=true&includeArchived=true&repo=<texto>` | Lista sesiones (descubre y fusiona sesiones locales). |
| `POST /api/sessions` | Registra una sesión manual. |
| `PATCH /api/sessions/:id` | Edita una sesión (`archived: true` inhabilita). |
| `POST /api/sessions/:id/archive` | `{ "archived": true\|false }` archiva o restaura. |
| `GET /api/sessions/:id/pane?lines=N` | Últimas líneas limpias del pane WezTerm (1-200 líneas, 35 por defecto). |
| `POST /api/sessions/:id/pane/input` | Envía `{action}` (`enter`, `yes`, `no`, `ctrl_c`, `up`, `down`, `left`, `right`, `esc`) o `{text}` (máx. 200; `submit: true` envía texto + Enter). |
| `GET /api/messages?q=&kind=` | Lista/busca el historial de la cola. |
| `POST /api/messages` | Crea un mensaje/orden (`kind` por defecto `message.send`). |
| `PATCH /api/messages/:id` | Edita un mensaje mientras esté `pending`. |
| `POST /api/messages/:id/approve` | Aprueba y despacha (409 en doble clic). |
| `POST /api/messages/:id/return` | Devuelve con `{note?}`; si `from === "NEON-ORQ"` o es relay, escribe `RET-<id>.json` y avisa. |
| `POST /api/messages/:id/reject` | Rechaza con `{note?}`. |
| `POST /api/messages/:id/retry` | Re-despacha un mensaje `approved` cuyo último despacho falló (`dispatch.ok === false`). |
| `POST /api/batches/:id/reping` | Reintenta manualmente el ping/manifiesto de un lote volcado. |
| `GET /access`, `POST /access` | Página y envío del PIN/token (solo con `BRIDGE_ACCESS_TOKEN`). |
| `GET /` y estáticos | UI de la Aduana y Oficina Pixel Art (`public/`). |

**WebSocket** `/ws` (misma autenticación que la API): al conectar envía `{type:"hello", data:{ok:true}}` y luego difunde `message.queued`, `message.updated`, `sessions.updated`, `trigger.updated`, `automode.updated` y `telemetry:update`.

---

## 4. Variables de entorno (resumen)

Todas están documentadas en `.env.example`. `bridge-agents init` escribe un subconjunto seguro por defecto en `~/.bridge-agents/.env` (nunca en `process.cwd()`); el servidor, `doctor`, `bin/bridge-agents.js` y el MCP buscan primero `./.env` y hacen fallback a `~/.bridge-agents/.env`.

- **Servidor y Drive:** `PORT`, `BRIDGE_DRIVE_DIR`, `BRIDGE_DATA_DIR`.
- **Seguridad/exposición:** `BRIDGE_ACCESS_TOKEN` (si está vacío, solo loopback local; remoto → 403), `BRIDGE_ENABLE_NGROK` (`false` por defecto en `scripts/start-hidden.ps1`; solo con token) y `BRIDGE_NGROK` (túnel automático de `start`/`index.js`: activo si no es `false` y ngrok está en PATH; `false` lo apaga; el enlace sale como `ngrokUrl` en `/api/config`).
- **Comportamiento:** `BRIDGE_DRY_RUN` (`init` escribe `false` por defecto; `--dry-run` escribe `true`; el servidor simula si falta la variable), `BRIDGE_AUTO_MODE` (`init` escribe `true` por defecto; el servidor lo trata como `true` si falta y solo `false` lo apaga para flujo manual HITL), `BRIDGE_AUTO_RELAY`, `BRIDGE_INCLUDE_CONTEXT`, `BRIDGE_PROJECTS_ROOT`.
- **SMTP/Gmail:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_TO`, `SMTP_TIMEOUT_MS`, `SMTP_ATTEMPTS`, `SMTP_RETRY_MS`, `BRIDGE_TRIGGER_TAG`.
- **MCP:** `BRIDGE_API_URL`.
- **Terminal/arranque:** `BRIDGE_SPAWN_DELAY_MS`, `BRIDGE_PANE_CAPTURE_DELAY_MS`, `BRIDGE_ENTER_DELAY_MS`, `BRIDGE_STARTUP_CHECKS_MS`, `BRIDGE_STARTUP_ALERT_ON_BLOCK`.
- **`cmd.run`:** `BRIDGE_CMD_TIMEOUT_MS`, `BRIDGE_CMD_RESULT_MAX`.
- **Lotes/logs:** `BRIDGE_BATCH_SWEEP_MS`, `BRIDGE_BATCH_RETRY_MS`, `BRIDGE_BATCH_FLUSHING_TTL_MS`, `BRIDGE_PING_LOG_MAX_BYTES`.
- **Watcher/rotación:** `BRIDGE_WATCH_POLL_MS`, `BRIDGE_WATCHER_GRACE_MS`, `BRIDGE_FAILED_ALERT_THROTTLE_MS`, `BRIDGE_ARCHIVE_MAX_FILES`.
- **Sesiones descubiertas:** `BRIDGE_CLAUDE_PROJECTS`, `BRIDGE_OPENCODE_DB`, `BRIDGE_GROK_PROJECTS`, `BRIDGE_GEMINI_CONVERSATIONS`, `BRIDGE_RECENT_LIMIT`.
- **Telemetría:** `BRIDGE_TELEMETRY_POLL_MS`, `BRIDGE_TELEMETRY_IDLE_MS`, `BRIDGE_TELEMETRY_RECENT_MS`, `BRIDGE_TELEMETRY_INDEX_MS`, `BRIDGE_TELEMETRY_APPROVAL_MS`, `BRIDGE_TELEMETRY_TAIL_BYTES`, `BRIDGE_TELEMETRY_SUBAGENT_IDLE_MS`.
- **Sistema (opcional):** `XDG_RUNTIME_DIR` (WezTerm con XDG; en Windows se inyecta `WEZTERM_UNIX_SOCKET` automáticamente).

---

## 5. Reglas de validación y seguridad que afectan a Gemini

- **Límites:** `body` máx. 500 000 caracteres; `cmd.command` y `spawn.initialPrompt` máx. 32 000; `cmd.cwd` máx. 500; `title` máx. 250 en una línea; JSON HTTP máx. 12 MB.
- **Rutas:** `attachments[].path` debe ser relativo, sin `..`, sin `\0` y sin ruta absoluta; `resolveInside`/`isPathInside` bloquean escapes, symlinks/junctions y enlaces rotos.
- **Slugs/IDs:** `project` `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$` (no reservados); `targetProject` `^[a-z0-9-]+$`; `id` `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$`.
- **Modo AUTO:** `cmd.run` exige `cwd` dentro de `BRIDGE_PROJECTS_ROOT`, prefijo seguro, sin operadores/destructivos y sin `node -e/--eval/-p/--print`, `pnpm exec/dlx` ni `npx`; `session.spawn` exige `repo` dentro de `BRIDGE_PROJECTS_ROOT`. La allowlist **no es sandbox**; la aprobación manual no la aplica.
- **Selección del servidor MCP:** `bridge-agents init` genera el launcher estable `~/.bridge-agents/mcp-server.cjs` (usa `mcp/server.js` instalado o cae a `npx -y github:Narizaico-code/bridge-agents mcp`) y registra `node <home>/.bridge-agents/mcp-server.cjs` con backup `.bak.<ts>` en Claude Code (`~/.claude.json`, merge estricto sobre `mcpServers["bridge-agents"]`), OpenCode (`~/.config/opencode/opencode.json`), Cursor (`~/.cursor/mcp.json`), Grok Build (`~/.grok/mcp.json`), Antigravity (`~/.gemini/config/mcp_config.json`) y Codex CLI (`~/.codex/config.toml`, sección `[mcp_servers.bridge-agents]`); si Cursor está seleccionado y `cursor-agent` existe en PATH ejecuta `cursor-agent mcp enable bridge-agents`. `npx bridge-agents mcp` es el mismo servidor por stdio y `docs/mcp-config-ejemplos.json` contiene ejemplos manuales para los seis. En Windows, `init` además activa el arranque oculto con Windows (`bridge-agents autostart enable|disable|status`, `--no-autostart` para omitir).
- **Secretos:** nunca escribas contraseñas, tokens, claves API ni credenciales en `body`, `title`, `note` ni adjuntos; todo se sincroniza a Drive y queda en logs.
