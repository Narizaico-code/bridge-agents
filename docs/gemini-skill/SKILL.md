---
name: bridge-agentes
description: Opera el puente Human-in-the-Loop bridge-agents desde una sesión de Gemini en la nube usando Google Drive (outbox/inbox/status.json) y disparadores de Gmail, con contratos exactos para message.send, neon.relay, session.spawn, session.archive y cmd.run.
---

# Skill de Gemini para operar `bridge-agents`

Esta skill describe cómo una sesión de Gemini en la nube (por ejemplo `NEON-ORQ`) se comunica con el servidor local **Aduana** de `bridge-agents` usando **Google Drive para escritorio** y **Gmail** como disparador. El servidor local es el único que ejecuta acciones sobre la máquina (WezTerm, CLIs de agentes, PowerShell, SMTP). Gemini solo lee y escribe archivos JSON en Drive y lee los correos de aviso.

> Regla de oro: **todo lo que Gemini escribe en `outbox/` es una orden propuesta, no ejecutada**. El servidor la encola como `pending` y requiere aprobación humana en la Aduana, salvo que el modo AUTO esté activo (viene activo por defecto en instalaciones nuevas; el dueño puede pasar a manual con `BRIDGE_AUTO_MODE=false` o el botón AUTO). Nunca escribas en `inbox/`, `ingested/` ni `failed/`.

Configuración inicial (la ejecuta la persona en su máquina, no Gemini):

- `npx bridge-agents init` crea `bridge/` en Google Drive, escribe `.env`, registra el MCP y muestra la ruta de esta skill.
- `npx bridge-agents start` levanta la Aduana local; `npx bridge-agents doctor` diagnostica el entorno; `npx bridge-agents mcp` lanza el servidor MCP por stdio.

Rutas genéricas (multiplataforma; ajusta a tu instalación):

- Carpeta sincronizada de Google Drive: la ruta elegida con `bridge-agents init` y guardada en `BRIDGE_DRIVE_DIR` (típicamente `~/Google-Drive/bridge`, `<raíz-Drive>/bridge`, o una letra de unidad en Windows). En Drive es la raíz lógica `bridge/`.
- Repositorio local de un proyecto: ruta absoluta del proyecto, normalmente dentro de `BRIDGE_PROJECTS_ROOT` (por ejemplo `~/Projects/mi-proyecto` en Linux/macOS o `C:\Users\<TU_USUARIO>\Proyectos\mi-proyecto` en Windows).
- Referencia extendida (catálogo completo de modelos/efforts, ejemplos JSON completos de todo, API/WebSocket y variables de entorno): `docs/gemini-skill/REFERENCE.md`.

---

## 1. Estructura de carpetas en Google Drive

```text
bridge/
├── outbox/                  # órdenes que Gemini deja para que la Aduana las lea
├── inbox/                   # respuestas del servidor para Gemini (solo lectura)
├── ingested/                # archivos de outbox ya procesados (los mueve el servidor)
├── failed/                  # archivos de outbox inválidos + <archivo>.error.json
├── status.json              # snapshot global de sesiones y despachos
└── <slug-proyecto>/         # un directorio por proyecto (slug)
    ├── outbox/  inbox/  ingested/  failed/
    └── status.json          # snapshot filtrado al proyecto
```

Reglas de nombres y carpetas:

- `<slug-proyecto>` cumple `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$` (letras, números y guiones; sin espacios ni `..`). Las carpetas reservadas `outbox`, `inbox`, `ingested` y `failed` nunca son proyectos.
- Para `neon.relay`, `targetProject` es más estricto: `^[a-z0-9-]+$` (solo minúsculas, números y guiones) y `bridge/<targetProject>/inbox/` debe existir ya en Drive.
- El servidor vigila `bridge/outbox/` y `bridge/<slug-proyecto>/outbox/`. Para trabajo de proyecto usa **siempre** `bridge/<slug-proyecto>/outbox/`.
- Solo se procesan archivos `*.json` que no empiecen por punto. Google Drive publica en dos pasos; el watcher espera una ventana de gracia (`BRIDGE_WATCHER_GRACE_MS`, 30 s por defecto) antes de mover algo inválido a `failed/`.
- `ingested/` y `failed/` se rotan conservando los más recientes (`BRIDGE_ARCHIVE_MAX_FILES`, 200 por defecto).

### Nombres de archivo en `outbox/`

El campo `kind` del JSON manda si existe. Si se omite, el servidor lo deduce por el prefijo del nombre:

| Patrón de archivo | `kind` efectivo |
|---|---|
| `msg-<ID>.json` (o cualquier `*.json` sin prefijo especial) | `message.send` |
| `cmd-session-<ID>.json` | `session.spawn` |
| `cmd-run-<ID>.json` | `cmd.run` |
| `archive-<ID>.json` | `session.archive` |
| `relay-<ID>.json` | `neon.relay` |

El `id` debe cumplir `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$`. Si no envías `id`, se usa el nombre del archivo sin `.json`.

### Regla anti-duplicados de `outbox/` (obligatoria)

Antes de escribir una orden:

1. Lista el contenido exacto de `bridge/<slug-proyecto>/outbox/` (y, si dudas de un reintento, también `ingested/` e `inbox/`) y comprueba que no exista ya un archivo con el mismo `id` o el mismo propósito.
2. Cada orden debe tener un **ID único y nuevo** (incluye timestamp o sufijo aleatorio corto). Nunca reutilices ni sobrescribas un archivo existente.
3. Si el archivo ya está en `outbox/`, no lo dupliques: espera a que el servidor lo mueva a `ingested/` (o `failed/`). Si ya está en `ingested/`, la orden fue recibida; si crees que fue un error, crea una orden nueva con otro ID.
4. Escribe **un solo objeto JSON por archivo**, con extensión `.json`, sin BOM y sin comentarios. Si puedes, escribe primero un archivo temporal y luego renómbralo a su nombre final.
5. No crees dos archivos para la misma tarea en paralelo. Si paralelizas, cada tarea lleva su propio ID y, si aplica, su propio `batch`.

---

## 2. Disparador exacto de Gmail

El servidor local envía un correo SMTP (Gmail con contraseña de aplicación) cuando hay algo nuevo para Gemini. Asuntos exactos que genera el código:

- **Ping normal:** `[<BRIDGE_TRIGGER_TAG>] <slug-proyecto>/<id>` — `<BRIDGE_TRIGGER_TAG>` es `BRIDGE` por defecto (configurable en `.env`). Ejemplo: `[BRIDGE] mi-proyecto/MSG-a1b2c3`.
- **Relay Neon → Neon:** `[BRIDGE-NEON] <slug-proyecto-destino>/MSG-RELAY-<id>`. **Filtro exacto de Gmail:** `subject:"[BRIDGE-NEON] <slug-proyecto>/"` (sustituye `<slug-proyecto>` por el destino real; las comillas forman parte de `subject:`).
- **Lote:** `[<TAG>] <slug-proyecto>/BATCH-<batchId>`.
- **Devolución humana:** `[<TAG>] <slug-proyecto>/RET-<id>`.
- **Arranque bloqueado:** `[<TAG>] <slug-proyecto>/RET-startup-<sessionId>-<ts>`.
- **Archivo fallido:** `[<TAG>] <slug-proyecto>/RET-failed-<stamp>`.

Configuración recomendada en Gmail:

1. Crea una contraseña de aplicación en la cuenta que envía los pings (`SMTP_USER`/`SMTP_TO`) y colócala en `.env` como `SMTP_PASS` (nunca la contraseña normal).
2. Crea filtros/etiquetas por proyecto, por ejemplo `subject:"[BRIDGE] <slug-proyecto>/"` y `subject:"[BRIDGE-NEON] <slug-proyecto>/"`.
3. El "disparador" de Gemini debe reaccionar a esos correos (o sondear Drive tras el aviso). Si el trigger está pausado en la Aduana (`POST /api/trigger/toggle` o botón `PAUSAR TRIGGER`), no saldrá ningún correo aunque el mensaje se apruebe.
4. `RET-*`, `RET-startup-*`, `RET-failed-*` y los pings de lote usan el tag normal; el relay usa siempre `[BRIDGE-NEON]` sin importar `BRIDGE_TRIGGER_TAG`.

---

## 3. Barrera por lote (`batch`) y regla `urgent: false`

Cuando se lanzan varias tareas en paralelo, los pings individuales se retienen para no despertar a Gemini una vez por respuesta.

- Forma del lote al crear una orden o respuesta: `"batch": { "id": "lote-2026-01", "expected": 3, "timeoutMin": 45 }`.
  - `batch.id`: `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`; `expected`: entero `>= 1`; `timeoutMin`: número positivo (45 por defecto).
- También puedes enviar solo `"batchId": "lote-2026-01"` para asociar una respuesta a un lote ya abierto. Si la sesión origen ya tiene `batchId`, el servidor lo hereda.
- Mientras el lote está abierto, los pings individuales de `cmd.run`/respuestas se **retienen**. Al llegar `expected` respuestas (o vencer `timeoutMin`), el servidor escribe `inbox/BATCH-<batchId>.json` y envía **un único** correo de lote.
- **Regla obligatoria:** reportes normales, cierres y mensajes dentro de un lote usan siempre `"urgent": false`.
- `"urgent": true` salta la barrera y envía ping inmediato; además impide que una sesión `ephemeral` se autoarchive al recibir el reporte. Resérvalo solo para bloqueos críticos.
- Los archivos `RET-*`, `RET-startup-*` y `RET-failed-*` nunca pasan por la barrera de lote.

---

## 4. Contratos JSON de órdenes (`outbox/`)

Cada archivo de `outbox/` es un objeto JSON. El servidor valida tamaños y tipos; si algo falla, el archivo termina en `failed/` con `<archivo>.error.json` y se avisa por `RET-failed-*`.

Campos comunes útiles:

| Campo | Tipo / regla | Nota |
|---|---|---|
| `id` | string `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$` | Opcional; si falta se usa el nombre del archivo |
| `kind` | `message.send` \| `session.spawn` \| `cmd.run` \| `session.archive` \| `neon.relay` | Si falta se deduce del nombre |
| `project` | slug `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$` | En `bridge/<proyecto>/outbox/` se usa el directorio |
| `phase` | `P0` \| `P1` \| `P2` | Por defecto `P0` |
| `from` | ID de sesión válido | Quién envía la orden |
| `to` | ID de sesión válido | Destino (en `cmd.run` y `session.archive` por defecto `ADUANA`) |
| `title` | string (máx. 250, una línea) | Se limpian saltos de línea |
| `body` | string (máx. 500 000) | Obligatorio en `message.send` salvo que haya título o adjuntos |
| `attachments` | lista `{ "path": "relativa/al/repo", "content": "texto", "included": true }` | `path` relativo, sin `..` ni rutas absolutas |
| `writeToRepoFirst` | boolean | Si `true`, al aprobar escribe los adjuntos en el repo destino antes de inyectar el prompt |
| `batch` / `batchId` / `urgent` | ver sección 3 | `urgent` booleano; normal siempre `false` |

### 4.1 `message.send`

Mensaje hacia una sesión local o hacia `NEON-ORQ`.

```json
{
  "id": "msg-demo-001",
  "kind": "message.send",
  "project": "mi-proyecto",
  "phase": "P1",
  "from": "NEON-ORQ",
  "to": "OPENCODE-EJECUTOR",
  "title": "Implementar formulario",
  "body": "Texto completo del encargo o reporte.",
  "dir": "in",
  "writeToRepoFirst": true,
  "attachments": [
    { "path": "docs/briefs/formulario.md", "content": "# Brief\n...", "included": true }
  ],
  "batch": { "id": "lote-form", "expected": 2, "timeoutMin": 45 },
  "urgent": false
}
```

- Si `to` es `NEON-ORQ`: al aprobarse, la Aduana escribe `inbox/MSG-<id>.json` y envía el ping SMTP. Con `writeToRepoFirst: true` intenta escribir los adjuntos en el repo de la sesión destino si tiene repo local; si no, deja el paquete en `inbox/`.
- Si `to` es una sesión local: al aprobar escribe los adjuntos en su repo (si `writeToRepoFirst: true`) e inyecta el prompt en su pane de WezTerm; si el pane no existe, intenta revivir la sesión.
- `dir`: `"in"` para NEON→local, `"out"` para local→NEON (metadato de filtro/UI; el despacho depende de `to`).

### 4.2 `neon.relay` (relay entre proyectos)

```json
{
  "id": "relay-demo-001",
  "kind": "neon.relay",
  "project": "proyecto-origen",
  "targetProject": "proyecto-destino",
  "from": "NEON-ORQ",
  "to": "NEON-ORQ",
  "title": "Pasar hallazgos a proyecto destino",
  "body": "Resumen y referencias para el proyecto destino.",
  "attachments": [],
  "urgent": false
}
```

- `project` es el proyecto **origen** (obligatorio); `targetProject` es el **destino**: `^[a-z0-9-]+$`, distinto del origen (sin auto-bucle) y debe existir `bridge/<targetProject>/inbox/` en Drive antes de encolar/aprobar.
- Al aprobarse, el servidor entrega `inbox/MSG-RELAY-<id-sin-prefijo-relay->.json` en el destino y manda ping `[BRIDGE-NEON] <targetProject>/MSG-RELAY-<id>`.
- Puede auto-aprobarse con el modo AUTO activo (por defecto en instalaciones nuevas, `BRIDGE_AUTO_MODE=true`) o con `BRIDGE_AUTO_RELAY=true`; si no, espera aprobación humana.

### 4.3 `session.spawn` (crear/lanzar una sesión)

```json
{
  "id": "cmd-session-demo-001",
  "kind": "session.spawn",
  "project": "mi-proyecto",
  "phase": "P2",
  "from": "NEON-ORQ",
  "title": "Nueva sesión ejecutora",
  "body": "Contexto opcional para la orden.",
  "spawn": {
    "id": "OPENCODE-DEMO-01",
    "tool": "OpenCode Go",
    "model": "opencode-go/deepseek-v4.1-flash",
    "role": "EJECUTOR",
    "phase": "P2",
    "repo": "~/Projects/mi-proyecto",
    "animal": "frog",
    "effort": "high",
    "initialPrompt": "Lee el README y ejecuta la tarea X. Al terminar reporta con bridge_send_message.",
    "ephemeral": true
  },
  "batch": { "id": "lote-demo", "expected": 1, "timeoutMin": 45 },
  "urgent": false
}
```

Reglas de `spawn`:

- Campos: `id`, `tool`, `model`, `role`, `phase`, `repo`, `animal`, `effort`, `initialPrompt`, `ephemeral`.
- `tool` y `model` deben pertenecer exactamente al catálogo local `configs/models.json` (catálogo completo en `REFERENCE.md` §1). Si no, la orden falla.
- `role`: `ORQUESTADOR`, `JEFE`, `EXTRA`, `EJECUTOR` o `JUEZ`; `phase`: `P0`, `P1` o `P2`; `animal`: `cat`, `fox`, `frog`, `owl`, `dog` o `bot`.
- `effort`: si se omite o queda vacío se usa `defaultEffort` del modelo; si el valor no está en `efforts`, se rechaza. En OpenCode/OpenCode Go viaja como sufijo `#effort` del Model ID en la línea de comandos.
- `initialPrompt`: máximo 32 000 caracteres. Si es largo (>1200), multilínea o contiene `%`/comillas, el servidor lo guarda en `docs/briefs/` del repo destino y el CLI recibe una instrucción corta para leerlo; si es corto, viaja inline.
- `ephemeral: true`: sesión de un solo uso. Cuando envía un reporte normal (`message.send` con `to: "NEON-ORQ"` y `urgent !== true`) se archiva e inhabilita automáticamente (no cierra el pane).
- `repo` debe ser una ruta absoluta existente en la máquina local. En **modo AUTO**, `session.spawn` solo se auto-aprueba si `repo` está dentro de `BRIDGE_PROJECTS_ROOT` (comprobación realpath); fuera de esa raíz queda pendiente para aprobación humana. Usa siempre rutas dentro de `BRIDGE_PROJECTS_ROOT`.
- Si `tool` es `Gemini Neon`, no se abre WezTerm: se registra una sesión nube con terminal `Nube + Trigger Gmail`.
- Herramienta MCP equivalente: `bridge_request_session` (mismo `kind: "session.spawn"`).

### 4.4 `session.archive` (archivar/inhabilitar sesiones)

```json
{
  "id": "archive-demo-001",
  "kind": "session.archive",
  "project": "mi-proyecto",
  "from": "NEON-ORQ",
  "archive": {
    "sessionIds": ["OPENCODE-DEMO-01"],
    "idleExcept": [],
    "allProjects": false,
    "silent": false,
    "includeBlocked": false
  }
}
```

Reglas de `archive`:

- Objeto con **al menos** `sessionIds` no vacío (lista de strings) o `idleExcept` (lista de strings, aunque sea vacía).
- `idleExcept`: archiva las sesiones `idle` (y `blocked_startup` si `includeBlocked: true`) del proyecto, excepto las listadas.
- `allProjects: true`: solo surte efecto si `project` es `bridge-agentes`; entonces el barrido por `idleExcept` aplica a todos los proyectos.
- `silent: true`: no envía ping SMTP. No cierra panes de WezTerm.
- Las sesiones auto-descubiertas (`claude:*`, `grok:*`, `gemini:*`, `opencode:*` o `source` descubierto) nunca se archivan/inhabilitan.
- Escribe `inbox/RES-<id>.json` y (salvo `silent`) envía ping `[<TAG>] <project>/RES-<id>`.

### 4.5 `cmd.run` (comando PowerShell en la PC local)

```json
{
  "id": "cmd-run-demo-001",
  "kind": "cmd.run",
  "project": "mi-proyecto",
  "from": "NEON-ORQ",
  "cmd": {
    "cwd": "~/Projects/mi-proyecto",
    "command": "git status --short",
    "timeoutMs": 90000
  },
  "batch": { "id": "lote-demo", "expected": 2, "timeoutMin": 45 },
  "urgent": false
}
```

Reglas de `cmd.run`:

- `cmd.cwd` (máx. 500 caracteres, ruta absoluta existente) y `cmd.command` (máx. 32 000) son obligatorios. `cmd.timeoutMs` opcional: entero entre `1000` y `300000` ms (90 000 por defecto).
- En Windows se ejecuta con `powershell.exe -NoProfile -NonInteractive -EncodedCommand <UTF-16LE base64>`, `windowsHide: true`, sin shell intermedia. La salida se recorta a `BRIDGE_CMD_RESULT_MAX` (20 000 caracteres por defecto).
- **Normalmente requiere aprobación humana.** En modo AUTO solo se auto-aprueba si se cumplen todas:
  1. `cwd` está dentro de `BRIDGE_PROJECTS_ROOT` (ruta real, resistente a symlinks/junctions).
  2. `command` empieza por `mkdir`, `git`, `pnpm`, `node`, `dir`, `ls` o `Get-ChildItem`, sin operadores `; & | > <` ni saltos de línea, y sin palabras destructivas (`rm`, `rd`, `rmdir`, `del`, `erase`, `remove-item`, `format-`, `reg`).
  3. No contiene escapes de ejecución arbitraria: `node -e/--eval/-p/--print`, `pnpm exec`, `pnpm dlx` y `npx` quedan **pendientes** para aprobación humana.
- **La allowlist no es una sandbox:** la aprobación manual no aplica esas restricciones. No envíes comandos destructivos ni fuera del repo aunque el modo AUTO esté activo.
- Al terminar escribe `inbox/RES-<id>.json` y, si la orden vino de `NEON-ORQ` o tiene `batchId`, dispara ping (sujeto a la barrera de lote).

### 4.6 `batch` / `urgent` en todos los tipos

`batch`, `batchId` y `urgent` se aceptan en todos los tipos y en `POST /api/messages`. `batch` y `batchId` no pueden contradecirse. Un `batch` sin `batchId` crea el lote al encolar; `batchId` solo asocia a un lote existente. Si el lote no existe, `batchId` se guarda pero no hay retención por barrera.

---

## 5. Lectura de `inbox/` y `status.json`

El servidor escribe estos archivos en `bridge/<slug-proyecto>/inbox/` (o `bridge/inbox/` sin proyecto). Gemini debe **leerlos, no escribirlos ni borrarlos**. Pueden aparecer con retraso por la sincronización de Drive. Los ejemplos JSON completos están en `REFERENCE.md` §2.

| Archivo | Cuándo aparece | Campos clave para Gemini |
|---|---|---|
| `MSG-<id>.json` | Se aprueba un `message.send` hacia `NEON-ORQ` | `id`, `kind`, `project`, `phase`, `dir`, `from`, `to`, `title`, `body`, `note`, `writeToRepoFirst`, `attachments[]` (solo `included !== false`), `approvedAt`; puede incluir `spawn`, `archive`, `cmd`, `batchId`, `urgent: true` |
| `MSG-RELAY-<id>.json` | Se aprueba un `neon.relay` en el inbox destino | `id` (`MSG-RELAY-...`), `originalId`, `kind: "neon.relay"`, `project` (destino), `fromProject`, `dir: "in"`, `from`, `to`, `phase`, `title`, `body`, `note`, `urgent`, `attachments`, `approvedAt` |
| `RES-<id>.json` | Fin de `cmd.run` o `session.archive` | `cmd.run`: `originalId`, `kind`, `status` (`completed`/`failed`), `project`, `from`, `cwd`, `command`, `exitCode`, `timedOut`, `timeoutMs`, `durationMs`, `stdout`, `stderr`, `stdoutTruncated`, `stderrTruncated`, `finishedAt` (+ `batchId`). `session.archive`: `originalId`, `status: "completed"`, `archivedIds`, `skippedIds`, `notFoundIds`, `finishedAt` (+ `batchId`) |
| `RET-<id>.json` | El humano devuelve un mensaje desde la Aduana | `originalId`, `status: "returned"`, `title`, `note` (nota humana = acción a seguir), `returnedAt`. Corrige y crea una orden nueva con otro ID |
| `RET-startup-<sessionId>-<ts>.json` | Arranque no confirmado en WezTerm | `id`, `kind: "startup.blocked"`, `status: "blocked_startup"`, `blockType` (`trust_prompt`/`pending_enter`/`cli_error`/`starting`), `reason`, `project`, `sessionId`, `paneId`, `tool`, `checks`, `tail`, `batchId: null`, `urgent: true`, `createdAt` |
| `RET-failed-<stamp>.json` | Archivo inválido en `outbox/` | `id`, `kind: "drive.failed"`, `status: "failed"`, `project`, `file`, `reason`, `size`, `attempts`, `failedAt`, `createdAt`, `urgent: true` |
| `BATCH-<batchId>.json` | El lote se completa o vence | `id` (`BATCH-<id>`), `kind: "batch.summary"`, `batchId`, `project`, `reason` (`completed`/`timeout`), `expected`, `receivedIds[]`, `missingCount`, `items[]`, `openedAt`, `flushedAt` |

`status.json` (en `bridge/status.json` y `bridge/<slug>/status.json`) es solo lectura para Gemini. Campos: `updatedAt`, `dryRun`, `triggerActive`, `autoMode`, `terminalBackend`, `sessions[]` (sin archivadas ni subagentes `:sub:`; cada una con `id`, `project`, `tool`, `model`, `effort`, `role`, `phase`, `repo`, `terminal`, `state`, `activityText`, `enabled`, `ephemeral`) y `recentDispatches[]` (últimos 20 con `id`, `kind`, `to`, `ok`, `dryRun`, `backend`, `paneId`, `error`, `at`). `dryRun: true` significa que el servidor simula despachos y no toca WezTerm/SMTP/PowerShell.

---

## 6. Herramientas MCP (`mcp/server.js`)

El servidor MCP local (stdio, `BRIDGE_API_URL` por defecto `http://127.0.0.1:4310`) expone exactamente tres herramientas:

| Herramienta | Uso | Parámetros relevantes |
|---|---|---|
| `bridge_send_message` | Encola un `message.send` (queda `pending` hasta aprobación humana). | `from`, `to` (req), `project`, `phase`, `title`, `body`, `writeToRepoFirst`, `repoRoot`, `batch`, `batchId`, `urgent`, `attachments` (`{path, content, readFromRepo?}`) |
| `bridge_request_session` | Pide una nueva sesión (`session.spawn`); valida `tool`/`model` contra `configs/models.json`. | `from`, `spawn` (req; `tool` y `model` req, más `id`, `role`, `phase`, `repo`, `animal`, `effort`, `ephemeral`, `initialPrompt`), `project`, `phase`, `title`, `body`, `batch`, `batchId`, `urgent` |
| `bridge_check_status` | Consulta un mensaje por `messageId` (`pending`/`approved`/`returned`/`rejected` + `note`) o lista sesiones habilitadas con `listSessions: true`. | `messageId`, `listSessions` |

Notas MCP:

- `bridge_send_message` y `bridge_request_session` devuelven `{ id, status }`; no ejecutan nada hasta la aprobación humana.
- Con `readFromRepo: true` el servidor MCP lee `path` dentro de `repoRoot` y rechaza rutas que salgan de esa carpeta; `repoRoot` es obligatorio en ese caso. También acepta `content` embebido.
- No existe herramienta MCP para aprobar, rechazar ni ejecutar `cmd.run`: esas acciones son siempre humanas en la Aduana.
- La regla de `urgent: false` en reportes normales aplica igual al usar MCP.

---

## 7. Flujo operativo recomendado para Gemini

1. **Al arrancar una tarea:** lee `bridge/<slug>/status.json` (si existe) y el inbox pendiente para no duplicar trabajo.
2. **Para pedir trabajo a un agente local:** crea un `message.send` en `bridge/<slug>/outbox/` con `to` igual al ID de la sesión local (o `cmd-session-...` con `session.spawn` si hay que abrir una sesión nueva). ID único y nuevo; verifica que no exista.
3. **Para responder a un mensaje aprobado:** si venía en un lote, incluye `batchId` (o hereda el de la sesión) y `urgent: false`. Si es una sesión efímera y ya terminaste, tu reporte normal a `NEON-ORQ` con `urgent: false` la archivará automáticamente.
4. **Espera el aviso:** no sondees en bucle cerrado; espera el correo con el asunto del proyecto (`[BRIDGE] <slug>/...`, `[BRIDGE-NEON] <slug>/...`, `BATCH-...`, `RET-...`) o revisa `inbox/` tras el aviso.
5. **Lee el archivo de inbox correspondiente** (`MSG-`, `MSG-RELAY-`, `RES-`, `RET-`, `RET-startup-`, `BATCH-`, `RET-failed-`) según el tipo de orden.
6. **Si llega un `RET-<id>`:** lee `note`, corrige y crea una orden nueva con ID nuevo. No reintentes el mismo archivo.
7. **Nunca escribas en `inbox/`, `ingested/` ni `failed/`**, y nunca borres archivos de Drive que no hayas creado tú en `outbox/`.
8. **Nunca incluyas secretos** (contraseñas, tokens, claves API) en `body`, `title`, `note` ni adjuntos; todo eso se guarda en Drive y en los logs de la Aduana.

---

## 8. Errores frecuentes y cómo evitarlos

- **`project inválido`**: usa letras, números y guiones, sin espacios ni `_`; para `neon.relay.targetProject` solo minúsculas, números y guiones.
- **`spawn.model no pertenece al catálogo`**: copia el Model ID exacto de `REFERENCE.md` §1 o de `configs/models.json`.
- **`batch.expected debe ser un entero >= 1`** o **`batch.id inválido`**: revisa la forma exacta del objeto `batch`.
- **`targetProject inválido` / `inbox inexistente` / auto-bucle**: el proyecto destino debe existir con su carpeta `inbox/` y ser distinto del origen.
- **Archivo en `failed/`**: revisa `<archivo>.error.json` y `RET-failed-*.json`; suele ser JSON mal formado, `id` inválido o un campo obligatorio ausente.
- **`cmd.run` no se auto-aprueba**: en modo AUTO puede ser por `cwd` fuera de `BRIDGE_PROJECTS_ROOT`, prefijo no permitido, operadores/destructivos o escape de ejecución arbitraria (`node -e`, `pnpm dlx`, `npx`…). Quedará pendiente para que un humano lo apruebe.
- **El trigger está mudo**: verifica `triggerActive` en `status.json` o que el humano no haya pausado el trigger en la Aduana; el relay igualmente depende de que el trigger esté activo.
- **No llega el correo**: revisa `SMTP_*` en `.env`, que `BRIDGE_DRY_RUN=false` para envío real, y que el filtro de Gmail use el asunto exacto.
- **Duda de seguridad/red**: sin `BRIDGE_ACCESS_TOKEN` solo funciona el loopback local; lo remoto/proxificado recibe 403. No pidas ni manejes el token.
