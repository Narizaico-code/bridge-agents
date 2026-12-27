[English](#english) · [Español](#espanol)

## English

# bridge-agents

**bridge-agents** is a **Human-in-the-Loop (HITL)** bridge between **cloud Gemini sessions** (Google Drive + Gmail) and **local CLI coding agents** on your machine: Claude Code, OpenCode / OpenCode Go, Grok Build, Antigravity CLI, Cursor, and Gemini / Gemini Neon. Every order enters a web **Aduana** queue where a human approves, returns, or rejects it; AUTO mode is on by default for new installs (`BRIDGE_AUTO_MODE=true`) and can be switched to manual HITL at any time with `BRIDGE_AUTO_MODE=false` or the AUTO button. It also ships a pixel-art office that visualizes live sessions, a local stdio **MCP server** for agents, and project relays (`neon.relay`).

**Keywords:** human-in-the-loop, HITL, multi-agent orchestration, Gemini, Google Drive, Gmail, SMTP, WezTerm, Claude Code, OpenCode, Grok Build, Antigravity CLI, Cursor, MCP (Model Context Protocol), Express, WebSocket, Windows, Aduana, pixel art office.

### Quick start (one command)

```bash
npx bridge-agents init
```

`init` is an **ultra-short 3-step wizard** with zero unnecessary questions: **(1)** your Gmail address (one line of context: mail goes directly from your PC to your own Gmail to wake Gemini; press `Enter` to skip if you are only testing locally), **(2)** the 16-letter Gmail App Password (the `https://myaccount.google.com/apppasswords` link is shown only if you entered an email), and **(3)** an arrow/`Space`/`Enter` checklist of agent CLIs (Claude Code, OpenCode, Cursor, Grok Build, Antigravity CLI and **Codex CLI**). It applies immediately when you confirm the checklist — there is no summary or `¿Aplicar...?` question. Sensible defaults need no typing: `bridge/` in `~/Google-Drive/bridge`, projects root `~/Proyectos`, local port `4310`, and `.env` in **`~/.bridge-agents/.env`** (creating the folder automatically; existing files are backed up as `.bak.<timestamp>`), never in `process.cwd()`. It also generates a secure `BRIDGE_ACCESS_TOKEN` automatically when missing, copies `docs/gemini-skill/SKILL.md` to `bridge/GEMINI-SKILL.md`, registers the MCP server in the selected agents (Codex uses `~/.codex/config.toml`), and **copies a ready-to-paste Gemini block to the system clipboard** (Windows PowerShell/clip.exe, macOS `pbcopy`, Linux `wl-copy`/`xclip`/`xsel`, silent fallback if unavailable) containing the full `SKILL.md`, the Drive `bridge/` folder and the Gmail filter `subject:"[BRIDGE-NEON] <slug-proyecto>/"`. It ends with a short 4–6 line closing. From any working directory, `start`/`doctor`/`mcp` load `./.env` first when present and automatically fall back to `~/.bridge-agents/.env`.

**Fallbacks if the package is not on npm yet:**

```bash
npx github:Narizaico-code/bridge-agents init
# or from a clone:
git clone <repo-url> bridge-agents
cd bridge-agents
pnpm install
node bin/bridge-agents.js init
```

**Then finish the loop:**

1. **Open Gemini and press `Ctrl+V`.** The clipboard block creates/saves the `bridge-agentes` skill with the complete `SKILL.md` content and states your `bridge/` folder in Google Drive plus the exact Gmail filter (`subject:"[BRIDGE-NEON] <slug-proyecto>/"`).
2. **Start the Aduana:** `npx github:Narizaico-code/bridge-agents start` (or `npx bridge-agents start`; UI at `http://127.0.0.1:4310`).
3. **Check your setup from any folder:** `npx github:Narizaico-code/bridge-agents doctor`.

### What `init` does

- **Three inputs only.** It asks for the Gmail address (optional; empty skips SMTP), the 16-letter App Password only if an email was entered, and the agent checklist. There are no questions for the `bridge/` folder, project slug, projects root, port, remote token or email opt-in, and no summary confirmation: everything is applied as soon as the checklist is confirmed. `Ctrl+C` before confirming exits cleanly without writing files.
- **Safe defaults, zero friction.** `bridge/` defaults to `~/Google-Drive/bridge` (override with `--drive-dir`), `BRIDGE_PROJECTS_ROOT` to `~/Proyectos` (override with `--projects-root`), port to `4310` (`--port`) and `.env` to `~/.bridge-agents/.env` (`--env-path`/`--dotenv`). It writes `BRIDGE_DRY_RUN=false` (real dispatch; `--dry-run` writes `true`), `BRIDGE_ENABLE_NGROK=false`, `BRIDGE_AUTO_MODE=true` (AUTO mode on by default; `cmd.run` is still protected by the allowlist + `BRIDGE_PROJECTS_ROOT`, and you can switch to manual HITL anytime with `BRIDGE_AUTO_MODE=false` or the AUTO button in the Aduana) and generates a 256-bit `BRIDGE_ACCESS_TOKEN` automatically when missing (`--no-remote` opts out). Existing `.env` files are backed up as `.env.bak.<timestamp>` and unknown variables are preserved.
- **Never writes `.env` in `process.cwd()`.** Running `init` via `npx` from `C:\Windows\System32` or any other folder saves the configuration in `~/.bridge-agents/.env` (creating `~/.bridge-agents/`). `configs/config.js`, `bin/bridge-agents.js` (`start`, `doctor`, …), `src/cli/doctor.js` and `mcp/server.js` load `./.env` first when the current folder has one, then fall back to `~/.bridge-agents/.env`, so `npx github:Narizaico-code/bridge-agents start` works from any folder after `init`.
- **Gmail is optional and direct.** Mail goes straight from your PC to your own Gmail (no intermediary servers) using a 16-letter App Password from https://myaccount.google.com/apppasswords; `SMTP_TO = SMTP_USER` (no separate destination question) and the recommended filter is `subject:"[BRIDGE-NEON]"` → Skip Inbox (Archive) + Never send to Spam + label `Bridge`.
- **Agent checklist with Codex.** It checks `claude`, `opencode`, `cursor-agent`, `grok`, `agy` and `codex` in `PATH` (injectable/mockable for tests), shows `(detectado)` vs `(no instalado)`, pre-selects detected CLIs and uses arrow keys `↑/↓`, `Space` and `Enter` in a TTY (text fallback in non-TTY/CI). Configs are registered with `--agents claude,opencode,cursor,grok,antigravity,codex|all|none`; existing files are backed up as `<file>.bak.<timestamp>` and merged non-destructively. Grok Build uses `~/.grok/mcp.json` (separate from Cursor `~/.cursor/mcp.json`) and **Codex CLI uses `~/.codex/config.toml`** with a valid `[mcp_servers.bridge-agents]` section (`command` + `args`), preserving existing TOML and never duplicating the section.
- **Gemini skill copied to the clipboard automatically.** On apply it copies `docs/gemini-skill/SKILL.md` into `bridge/GEMINI-SKILL.md` and builds a clean bilingual block instructing Gemini to create/save the `bridge-agentes` skill with the **complete** `SKILL.md` content, the `bridge/` folder in Google Drive and the filter `subject:"[BRIDGE-NEON] <slug-proyecto>/"`. The block is copied to the system clipboard (PowerShell `Set-Clipboard`/`clip.exe` with clean UTF-16LE on Windows, `pbcopy` on macOS, `wl-copy`/`xclip`/`xsel` on Linux; injectable for tests and silent fallback when no clipboard exists). The closing message is at most 6–8 lines and tells you to open Gemini and press `Ctrl+V`.
- **Prerequisites are reported without blocking.** Node.js ≥ 22.13 is checked before the CLI loads (older versions print a bilingual `winget install --id OpenJS.NodeJS.LTS --exact` / https://nodejs.org message). Missing Google Drive Desktop or WezTerm is reported with manual links; `--yes` and `--skip-install` never invoke `winget`, and the 3-step interactive flow does not add extra installer questions.
- **Windows login autostart + stable MCP launcher.** On Windows, `init` automatically enables hidden startup with Windows (no admin rights): it writes `~/.bridge-agents/start-hidden.vbs` and `~/.bridge-agents/start-bridge.cmd` (the CMD checks whether the configured port already responds before launching, avoiding duplicates) and copies `bridge-agents.vbs` into `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`. Disable it anytime with `bridge-agents autostart disable` or skip it during install with `--no-autostart`. `init` also writes the stable launcher **`~/.bridge-agents/mcp-server.cjs`** (it tries to require the installed `mcp/server.js` and automatically falls back to `npx -y github:Narizaico-code/bridge-agents mcp` if the `_npx` cache changes) and registers `node <home>/.bridge-agents/mcp-server.cjs` in every selected agent.

### CLI reference

| Command | What it does |
|---|---|
| `npx bridge-agents init` | 3-step wizard (Gmail, App Password, agent checklist including Codex); auto-applies defaults, writes `~/.bridge-agents/.env`, registers MCP via the stable launcher, enables Windows autostart, and copies the Gemini skill block to the clipboard. |
| `npx bridge-agents start [--port <n>]` | Starts the local server (`index.js`) in the foreground; loads `./.env` or falls back to `~/.bridge-agents/.env`. If `BRIDGE_NGROK` is not `false` and `ngrok` is installed, it reuses an active tunnel from `127.0.0.1:4040` or launches `ngrok http <port>` in the background, prints `Acceso remoto (ngrok): https://...`, and exposes it as `ngrokUrl` in `/api/config` plus a copyable badge in the Aduana top bar. Set `BRIDGE_NGROK=false` to disable it. |
| `npx bridge-agents doctor [--json]` | Checks Node.js ≥ 22.13, `.env` (`./.env` or `~/.bridge-agents/.env`), Drive/projects paths, token vs ngrok, WezTerm/PowerShell, and MCP configs (including Codex TOML). |
| `npx bridge-agents mcp` | Runs the stdio MCP server (`mcp/server.js`, loads the same `.env` fallback and honors `BRIDGE_API_URL`). |
| `npx bridge-agents autostart <enable\|disable\|status>` | Windows-only hidden login autostart (`~/.bridge-agents/start-hidden.vbs` + `start-bridge.cmd` + Startup copy); `status` reports paths and state. |
| `npx bridge-agents --help` / `--version` | Prints help or the package version. |

Useful `init` flags: `--yes/-y` (non-interactive), `--dry-run` (simulation), `--skip-install`, `--no-autostart` (skip Windows autostart), `--drive-dir`, `--projects-root`, `--slug` (optional advanced project folder), `--agents claude,opencode,cursor,grok,antigravity,codex|all|none`, `--base-dir` (base folder for MCP configs, defaults to your home), `--port`, `--email` (your Gmail, also used as recipient), `--smtp-pass`, `--remote`/`--no-remote`, `--token`, `--ngrok`, and **`--env-path <file>` (alias `--dotenv <file>`)** to choose the `.env` target (default `~/.bridge-agents/.env`).

MCP global config paths: **Claude Code `~/.claude.json`** (strict merge over `mcpServers["bridge-agents"]` with a `.bak.<ts>` backup, leaving every other key untouched), **OpenCode `~/.config/opencode/opencode.json`**, Cursor `~/.cursor/mcp.json`, Grok Build `~/.grok/mcp.json`, Antigravity `~/.gemini/config/mcp_config.json`, and Codex (`~/.codex/config.toml`). If Cursor is selected and `cursor-agent` is on `PATH`, `init` runs `cursor-agent mcp enable bridge-agents` automatically (best-effort) so it is ready immediately.

> **Why `--env-path` and not `--env-file`?** Node 24 intercepts `--env-file` (and `--env-file=...`) anywhere in `argv`, even after the script path. Both `init` and `doctor` therefore use `--env-path` with `--dotenv` as an alias.

### Connect Gemini (Drive + Gmail)

Install `docs/gemini-skill/SKILL.md` as a skill in your cloud Gemini session (for example `NEON-ORQ`) and adjust `<slug>` to your project. `init` leaves a copy at `<bridge>/GEMINI-SKILL.md` and **copies the complete skill plus Drive folder and `subject:"[BRIDGE-NEON] <slug-proyecto>/"` filter to your clipboard**, so you only open Gemini and press `Ctrl+V`; the raw source is always at https://raw.githubusercontent.com/Narizaico-code/bridge-agents/main/docs/gemini-skill/SKILL.md. The detailed folder rules, anti-duplicate rule, batch barrier, and JSON contracts live in that skill; the extended reference (full model catalog, API, env vars, complete JSON examples) is in `docs/gemini-skill/REFERENCE.md`.

Drive layout (relative to your `bridge/` folder, synced by Google Drive Desktop):

```text
bridge/
├── outbox/  inbox/  ingested/  failed/
├── status.json
└── <slug>/
    ├── outbox/      # Gemini writes orders here (one JSON per order, unique id)
    ├── inbox/       # server writes MSG/RES/RET/BATCH packages here
    ├── ingested/    # orders already processed
    ├── failed/      # invalid JSON + <file>.error.json
    └── status.json
```

Gmail triggers emitted by the server (optional; create filters in Gmail):

- Notifications are sent directly from your PC to your own Gmail account (no intermediary servers). Create an App Password at https://myaccount.google.com/apppasswords and use the same address as sender and recipient.
- Recommended no-spam filter: `subject:"[BRIDGE-NEON]"` → Skip Inbox (Archive) + Never send to Spam + label `Bridge`.
- Relay between projects: `subject:"[BRIDGE-NEON] <slug>/"` (messages have subject `[BRIDGE-NEON] <slug>/MSG-RELAY-<id>`).
- Normal pings: `subject:"[BRIDGE] <slug>/"` (tag configurable with `BRIDGE_TRIGGER_TAG`; emits `[<tag>] <slug>/MSG-<id>`, `RES-<id>`, `RET-<id>`, `RET-startup-...`, `RET-failed-...`, `BATCH-<batchId>`).

### How it works

```text
Cloud Gemini (Drive + Gmail)                  Your local machine (bridge-agents)
  writes outbox/<file>.json   ──Drive sync──►  watcher → queue (pending)
  reads inbox/*.json          ◄──Drive sync──  human approves/returns in Aduana (127.0.0.1:4310)
  wakes up on Gmail ping      ◄──SMTP───────  dispatcher: WezTerm/CLI, cmd.run, relay, archive
                                               status.json ← session telemetry / dispatch audit
```

- **Order types:** `message.send` (prompt to a local session or report to `NEON-ORQ`), `session.spawn` (launch a new CLI session, optionally `ephemeral`), `session.archive`, `cmd.run` (PowerShell), and `neon.relay` (deliver a package into another project's `inbox/` and ping `[BRIDGE-NEON]`).
- **The Aduana is always available.** Every order enters the queue and is visible in the web Aduana (pending, approved, returned, or rejected); approval and return are protected against double clicks (HTTP 409). In the default AUTO mode eligible orders are auto-approved by the backend, and you can switch to manual HITL with `BRIDGE_AUTO_MODE=false` or the AUTO button.
- **Batches and `urgent: false`:** parallel tasks can share a `batch`; individual pings are held until `expected` answers arrive or `timeoutMin` expires, then a single `BATCH-<id>.json` and one email are sent. Normal reports always use `urgent: false`; `urgent: true` is reserved for critical blockers.
- **MCP tools:** `bridge_send_message`, `bridge_request_session`, and `bridge_check_status`. Local agents report with `bridge_send_message` (`project="<slug>"`, `urgent: false`). No MCP tool can approve or run commands: that is always human.
- **Dual-mode operation:** `init` writes `BRIDGE_DRY_RUN=false` so real dispatch (WezTerm/SMTP/PowerShell) works right away; run `bridge-agents init --dry-run` or set `BRIDGE_DRY_RUN=true` in `.env` to simulate safely.

### Security model (current)

- **AUTO mode is on by default.** New installs write `BRIDGE_AUTO_MODE=true`, and the server treats an unset `BRIDGE_AUTO_MODE` as `true`. Orders from `outbox/` can auto-approve, but `cmd.run` stays protected: it is auto-approved **only** if `cmd.cwd` is inside `BRIDGE_PROJECTS_ROOT` (realpath-aware, blocks symlink/junction escapes) and the command passes `isCmdRunAutoSafe`: safe prefix (`mkdir`, `git`, `pnpm`, `node`, `dir`, `ls`, `Get-ChildItem`), no operators (`; & | > <`) or newlines, no destructive words (`rm`, `rd`, `rmdir`, `del`, `erase`, `remove-item`, `format-`, `reg`), and **no arbitrary-execution escapes** (`node -e/--eval/-p/--print`, `pnpm exec`, `pnpm dlx`, `npx` stay pending). `session.spawn` is auto-approved only when `spawn.repo` is present and inside `BRIDGE_PROJECTS_ROOT`; otherwise it stays pending for human approval. You can switch to manual HITL at any time with `BRIDGE_AUTO_MODE=false` in `.env` or with the AUTO button in the Aduana (the toggle applies live).
- **Fail-closed outside loopback.** The server only listens on `127.0.0.1`. Without `BRIDGE_ACCESS_TOKEN`, strictly local loopback requests work, but any remote or proxied request (ngrok/Tailscale/proxy with external `X-Forwarded-For`) is rejected with **HTTP 403**, and WebSocket `/ws` follows the same rule. With a token, non-local requests must send `X-Bridge-Token: <token>`, `Authorization: Bearer <token>`, or the `bridge_access` cookie obtained from `/access`.
- **Tunnels and remote access.** The legacy hidden launcher `scripts/start-hidden.ps1` keeps `BRIDGE_ENABLE_NGROK=false` opt-in and never launches ngrok without a non-empty `BRIDGE_ACCESS_TOKEN`. The integrated server (`start`/`index.js`) tries the automatic ngrok tunnel when `BRIDGE_NGROK` is not `false` and ngrok is available (or forced with `BRIDGE_NGROK=true`), reusing an active tunnel pointing to the configured port instead of spawning duplicates; if ngrok is missing or lacks an authtoken it never crashes the server and prints one line with `winget install --id Ngrok.Ngrok --exact` and `ngrok config add-authtoken <token>`. Set `BRIDGE_NGROK=false` to turn it off. The link is exposed as `ngrokUrl` in `/api/config` and shown as a copyable badge in the Aduana top bar. Remote requests still obey fail-closed token auth.
- **AUTO mode hardening.** With `BRIDGE_AUTO_MODE=true`, `outbox/` orders can auto-approve, but `cmd.run` is auto-approved **only** if `cmd.cwd` is inside `BRIDGE_PROJECTS_ROOT` (realpath-aware, blocks symlink/junction escapes) and the command passes `isCmdRunAutoSafe`: safe prefix (`mkdir`, `git`, `pnpm`, `node`, `dir`, `ls`, `Get-ChildItem`), no operators (`; & | > <`) or newlines, no destructive words (`rm`, `rd`, `rmdir`, `del`, `erase`, `remove-item`, `format-`, `reg`), and **no arbitrary-execution escapes** (`node -e/--eval/-p/--print`, `pnpm exec`, `pnpm dlx`, `npx` stay pending). `session.spawn` is auto-approved only when `spawn.repo` is present and inside `BRIDGE_PROJECTS_ROOT`; otherwise it stays pending for human approval.
- **Honest limits:** the allowlist is **not** a sandbox. Manual approval does not apply the allowlist or cwd restriction. Treat every `cmd.run` as local code execution and review it before approving. `GET /api/config`, `/api/telemetry`, and `status.json` expose paths and activity metadata (no passwords): do not share them publicly.
- **Paths and secrets.** Attachment paths are validated against traversal/symlinks (`resolveInside`/`isPathInside`), slugs and IDs are validated, and `.env`, `data/`, logs, briefs, and `.pem`/`.key` files are git-ignored. Never put passwords, tokens, or API keys in `body`, `title`, `notes`, or Drive attachments. Tests generate their self-signed SMTP certificate at runtime with `node:crypto` (`test-helpers/smtp-cert.js`); there are no static `.pem` fixtures in the repository.

### Compatibility

- **Windows-first today.** Full experience on Windows 10/11 with WezTerm, PowerShell, and Google Drive Desktop: pane injection (`wezterm cli`), `cmd.exe /k`, `wt.exe`/PowerShell fallbacks, `cmd.run` via PowerShell, hidden launcher and watchdog scripts (`.ps1`/`.vbs`), and session discovery for installed CLIs.
- **Linux roadmap.** The core is already portable: Express/WebSocket server, Drive watcher, MCP stdio server, CLI `init`/`start`/`doctor`/`mcp`/`autostart`, Drive folder detection, and tests run on Node.js ≥ 22.13. Windows login autostart is Windows-only (`autostart status` reports it as unsupported elsewhere). What is still pending for Linux is terminal dispatch: adapting `src/wezterm.js`, `src/cmd-run.js`, `src/launch-plan.js`, and the startup verifier to `tmux`/`xterm`/`bash` instead of `cmd.exe`/`powershell.exe`/`wt.exe`. Until then, `bridge-agents doctor` reports Linux/macOS compatibility as an info note, and pane dispatch outside Windows is experimental — you can still run the server, MCP, watcher, and Aduana.
- **macOS:** same status as Linux (Drive detection supports `~/Library/CloudStorage/GoogleDrive-*`; terminal adapters pending).

### Requirements

| Requirement | Detail |
|---|---|
| Windows 10/11 (full dispatch) | WezTerm, PowerShell, `cmd.exe`; Linux/macOS core only for now. |
| Node.js ≥ 22.13 | Validated early by the CLI (`bridge-agents` exits with code 1 on older versions and prints `winget install --id OpenJS.NodeJS.LTS --exact` / https://nodejs.org). Needed for `node:sqlite` session discovery and `node --test`. |
| pnpm | Package manager for local development (`pnpm start`, `pnpm test`). |
| WezTerm | Main terminal backend (`wezterm cli spawn/send-text/get-text`). Fallbacks: `wezterm start`, `wt.exe`, `powershell.exe`. |
| Google Drive Desktop | Syncs `bridge/` (outbox, inbox, ingested, failed, `status.json`) between cloud Gemini and your machine. |
| Gmail + App Password | SMTP pings (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587` or `465`). Enable 2FA and create an App Password. |
| Agent CLIs in `PATH` | `opencode`, `claude`, `grok`, `agy`, `cursor-agent`, `codex`, `gemini` — whichever tools you use. |

### Development and tests

```bash
pnpm start        # node index.js
pnpm dev          # node --watch index.js
pnpm test         # node --test (native runner, no extra test deps)
pnpm mcp          # node mcp/server.js
npm pack --dry-run
```

Tests use local mocks for WezTerm, SMTP, and PowerShell; no real Google Drive, WezTerm, or credentials are needed. Packaging is whitelisted in `package.json` `files`, so `npm pack --dry-run` excludes `.env`, `data/`, tests, briefs, and `docs/public-release/`.

### Documentation

- [`docs/gemini-skill/SKILL.md`](docs/gemini-skill/SKILL.md) — operational skill/contracts for cloud Gemini (Drive layout, anti-duplicate rule, batch + `urgent: false`, order JSON contracts, inbox reading, MCP tools, common errors).
- [`docs/gemini-skill/REFERENCE.md`](docs/gemini-skill/REFERENCE.md) — extended reference: full model/effort catalog, complete JSON examples, API/WebSocket endpoints, environment variables.
- [`docs/mcp-config-ejemplos.json`](docs/mcp-config-ejemplos.json) — manual MCP config examples for Claude Code, OpenCode, Cursor, Grok Build, Antigravity, and Codex CLI.
- [`.env.example`](.env.example) — commented list of every environment variable and default.

### License

ISC (see `license` in `package.json`).

---

<a id="espanol"></a>

## Español

# bridge-agents

**bridge-agents** es un **puente Human-in-the-Loop (HITL)** entre sesiones de **Gemini en la nube** (Google Drive + Gmail) y **agentes locales de programación por CLI** en tu máquina: Claude Code, OpenCode / OpenCode Go, Grok Build, Antigravity CLI, Cursor y Gemini / Gemini Neon. Cada orden entra a la cola de la **Aduana** web donde una persona la aprueba, la devuelve o la rechaza; el modo AUTO viene activo por defecto en instalaciones nuevas (`BRIDGE_AUTO_MODE=true`) y puedes pasar a HITL manual en cualquier momento con `BRIDGE_AUTO_MODE=false` o el botón AUTO. Incluye una oficina pixel art con la actividad en vivo de las sesiones, un **servidor MCP local** (stdio) para agentes y relays entre proyectos (`neon.relay`).

**Palabras clave:** human-in-the-loop, HITL, orquestación multiagente, Gemini, Google Drive, Gmail, SMTP, WezTerm, Claude Code, OpenCode, Grok Build, Antigravity CLI, Cursor, MCP (Model Context Protocol), Express, WebSocket, Windows, Aduana, oficina pixel art.

### Inicio rápido (un comando)

```bash
npx bridge-agents init
```

`init` es un **asistente ultra-corto de 3 pasos** sin preguntas innecesarias: **(1)** tu correo de Gmail (una línea de contexto: el correo sale directo desde tu PC a tu propio Gmail para despertar a Gemini; pulsa `Enter` para omitir si solo pruebas en local), **(2)** la Contraseña de Aplicación de 16 letras de Gmail (el enlace `https://myaccount.google.com/apppasswords` solo se muestra si indicas correo) y **(3)** un menú con flechas `↑/↓`, `Espacio` y `Enter` para elegir los agentes MCP (Claude Code, OpenCode, Cursor, Grok Build, Antigravity CLI y **Codex CLI**). Se aplica de inmediato al confirmar el menú: no hay resumen ni pregunta `¿Aplicar...?`. Los valores por defecto no requieren escribir nada: `bridge/` en `~/Google-Drive/bridge`, raíz de proyectos `~/Proyectos`, puerto local `4310` y `.env` en **`~/.bridge-agents/.env`** (crea la carpeta automáticamente; si ya existe respalda como `.bak.<timestamp>`), nunca en `process.cwd()`. También genera `BRIDGE_ACCESS_TOKEN` automáticamente si falta, copia `docs/gemini-skill/SKILL.md` a `bridge/GEMINI-SKILL.md`, registra el MCP en los agentes elegidos (Codex en `~/.codex/config.toml`) y **copia al portapapeles del sistema un bloque listo para Gemini** (PowerShell/`clip.exe` en Windows, `pbcopy` en macOS, `wl-copy`/`xclip`/`xsel` en Linux; fallback silencioso si no hay portapapeles) con el `SKILL.md` completo, la carpeta `bridge/` de Drive y el filtro `subject:"[BRIDGE-NEON] <slug-proyecto>/"`. Cierra con 4–6 líneas. Desde cualquier carpeta, `start`/`doctor`/`mcp` buscan primero `./.env` y hacen fallback automático a `~/.bridge-agents/.env`.

**Respaldo si el paquete aún no está en npm:**

```bash
npx github:Narizaico-code/bridge-agents init
# o desde un clon:
git clone <repo-url> bridge-agents
cd bridge-agents
pnpm install
node bin/bridge-agents.js init
```

**Después completa el ciclo:**

1. **Abre Gemini y pulsa `Ctrl+V`.** El bloque del portapapeles crea/guarda la skill `bridge-agentes` con el contenido completo de `SKILL.md` e indica tu carpeta `bridge/` en Google Drive y el filtro exacto de Gmail (`subject:"[BRIDGE-NEON] <slug-proyecto>/"`).
2. **Arranca la Aduana:** `npx github:Narizaico-code/bridge-agents start` (o `npx bridge-agents start`; UI en `http://127.0.0.1:4310`).
3. **Comprueba el entorno desde cualquier carpeta:** `npx github:Narizaico-code/bridge-agents doctor`.

### Qué hace `init`

- **Solo 3 entradas.** Pide el correo de Gmail (opcional; vacío omite SMTP), la Contraseña de Aplicación de 16 letras solo si indicaste correo y el menú de agentes. No pregunta por la carpeta `bridge/`, el slug del proyecto, la raíz de proyectos, el puerto, el token remoto ni si activas avisos; tampoco hay resumen ni confirmación final: se aplica al confirmar el menú de agentes. `Ctrl+C` antes de confirmar sale limpiamente sin escribir archivos.
- **Defaults seguros y cero fricción.** `bridge/` usa `~/Google-Drive/bridge` (`--drive-dir` lo cambia), `BRIDGE_PROJECTS_ROOT` usa `~/Proyectos` (`--projects-root`), el puerto es `4310` (`--port`) y `.env` vive en `~/.bridge-agents/.env` (`--env-path`/`--dotenv`). Escribe `BRIDGE_DRY_RUN=false` (despacho real; `--dry-run` escribe `true`), `BRIDGE_ENABLE_NGROK=false`, `BRIDGE_AUTO_MODE=true` (modo AUTO activo por defecto; `cmd.run` sigue protegido por la allowlist + `BRIDGE_PROJECTS_ROOT`, y puedes pasar a HITL manual en cualquier momento con `BRIDGE_AUTO_MODE=false` o el botón AUTO de la Aduana) y genera automáticamente un `BRIDGE_ACCESS_TOKEN` de 256 bits si falta (`--no-remote` lo desactiva). Si `.env` ya existe crea backup `.env.bak.<timestamp>` y conserva variables ajenas.
- **Nunca escribe `.env` en `process.cwd()`.** Aunque ejecutes `init` vía `npx` desde `C:\Windows\System32` o cualquier otra carpeta, guarda la configuración en `~/.bridge-agents/.env` (creando `~/.bridge-agents/`). `configs/config.js`, `bin/bridge-agents.js` (`start`, `doctor`, …), `src/cli/doctor.js` y `mcp/server.js` cargan primero `./.env` si la carpeta actual tiene uno y caen automáticamente a `~/.bridge-agents/.env`, así `npx github:Narizaico-code/bridge-agents start` funciona desde cualquier carpeta tras `init`.
- **Gmail opcional y directo.** El correo sale directo desde tu PC a tu propia cuenta de Gmail (sin servidores intermedios) con una Contraseña de Aplicación de 16 letras de https://myaccount.google.com/apppasswords; `SMTP_TO = SMTP_USER` (sin pregunta de destino aparte) y filtro recomendado `subject:"[BRIDGE-NEON]"` → Omitir Recibidos (Archivar) + No enviar nunca a Spam + etiqueta `Bridge`.
- **Menú de agentes con Codex.** Detecta `claude`, `opencode`, `cursor-agent`, `grok`, `agy` y `codex` en `PATH` (inyectable/mockeable en tests), muestra `(detectado)` vs `(no instalado)`, pre-marca los detectados y en TTY usa flechas `↑/↓`, `Espacio` y `Enter` (fallback de texto sin TTY/CI). Registra las configs con `--agents claude,opencode,cursor,grok,antigravity,codex|all|none`; los archivos existentes se respaldan como `<archivo>.bak.<timestamp>` y se fusionan sin borrar nada. Grok Build usa `~/.grok/mcp.json` (separado de Cursor `~/.cursor/mcp.json`) y **Codex CLI usa `~/.codex/config.toml`** con una sección TOML válida `[mcp_servers.bridge-agents]` (`command` + `args`), preservando el contenido existente y sin duplicar la sección.
- **Skill de Gemini copiada automáticamente al portapapeles.** Al aplicar copia `docs/gemini-skill/SKILL.md` en `bridge/GEMINI-SKILL.md` y arma un bloque limpio bilingüe que pide a Gemini crear/guardar la skill `bridge-agentes` con el **contenido completo** de `SKILL.md`, la carpeta `bridge/` en Google Drive y el filtro `subject:"[BRIDGE-NEON] <slug-proyecto>/"`. El bloque se copia automáticamente al portapapeles del sistema (PowerShell `Set-Clipboard`/`clip.exe` con UTF-16LE limpio en Windows, `pbcopy` en macOS, `wl-copy`/`xclip`/`xsel` en Linux; inyectable en tests y fallback silencioso si no hay portapapeles). El cierre ocupa 6–8 líneas como máximo e indica abrir Gemini y presionar `Ctrl+V`.
- **Prerequisitos informativos, sin bloquear.** Node.js ≥ 22.13 se valida antes de cargar el CLI (si es menor imprime el aviso bilingüe con `winget install --id OpenJS.NodeJS.LTS --exact` / https://nodejs.org). Si faltan Google Drive Desktop o WezTerm se muestran enlaces manuales; `--yes` y `--skip-install` nunca invocan `winget` y el flujo interactivo de 3 pasos no añade preguntas de instalación.
- **Autostart con Windows + launcher MCP estable.** En Windows, `init` activa automáticamente el arranque oculto con Windows (sin administrador): genera `~/.bridge-agents/start-hidden.vbs` y `~/.bridge-agents/start-bridge.cmd` (el CMD comprueba si el puerto configurado ya responde antes de arrancar, evitando duplicados) y copia `bridge-agents.vbs` en `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`. Puedes quitarlo con `bridge-agents autostart disable` u omitirlo al instalar con `--no-autostart`. `init` también crea el launcher estable **`~/.bridge-agents/mcp-server.cjs`** (intenta requerir el `mcp/server.js` instalado y cae automáticamente a `npx -y github:Narizaico-code/bridge-agents mcp` si cambia la caché `_npx`) y registra `node <home>/.bridge-agents/mcp-server.cjs` en todos los agentes elegidos.

### Referencia del CLI

| Comando | Qué hace |
|---|---|
| `npx bridge-agents init` | Asistente de 3 pasos (Gmail, Contraseña de Aplicación, menú de agentes con Codex); aplica defaults, escribe `~/.bridge-agents/.env`, registra MCP con el launcher estable, activa el autostart de Windows y copia la skill de Gemini al portapapeles. |
| `npx bridge-agents start [--port <n>]` | Levanta el servidor local (`index.js`) en primer plano; carga `./.env` o cae a `~/.bridge-agents/.env`. Si `BRIDGE_NGROK` no es `false` y `ngrok` está instalado, reutiliza un túnel activo en `127.0.0.1:4040` o lanza `ngrok http <puerto>` en segundo plano, imprime `Acceso remoto (ngrok): https://...` y lo expone como `ngrokUrl` en `/api/config` y como badge copiable en la barra superior de la Aduana. Usa `BRIDGE_NGROK=false` para desactivarlo. |
| `npx bridge-agents doctor [--json]` | Verifica Node.js ≥ 22.13, `.env` (`./.env` o `~/.bridge-agents/.env`), rutas Drive/proyectos, token vs ngrok, WezTerm/PowerShell y configs MCP (incluido Codex TOML). |
| `npx bridge-agents mcp` | Lanza el servidor MCP por stdio (`mcp/server.js`, mismo fallback de `.env` y respeta `BRIDGE_API_URL`). |
| `npx bridge-agents autostart <enable\|disable\|status>` | Arranque oculto automático con Windows (`~/.bridge-agents/start-hidden.vbs` + `start-bridge.cmd` + copia en Startup); `status` muestra rutas y estado. |
| `npx bridge-agents --help` / `--version` | Muestra la ayuda o la versión del paquete. |

Opciones útiles de `init`: `--yes/-y` (no interactivo), `--dry-run` (simulación), `--skip-install`, `--no-autostart` (omite el autostart de Windows), `--drive-dir`, `--projects-root`, `--slug` (carpeta de proyecto opcional avanzada), `--agents claude,opencode,cursor,grok,antigravity,codex|all|none`, `--base-dir` (carpeta base para configs MCP; por defecto tu carpeta de usuario), `--port`, `--email` (tu Gmail, también usado como destino), `--smtp-pass`, `--remote`/`--no-remote`, `--token`, `--ngrok` y **`--env-path <archivo>` (alias `--dotenv <archivo>`)** para elegir el `.env` destino (por defecto `~/.bridge-agents/.env`).

Rutas globales reales de MCP: **Claude Code `~/.claude.json`** (merge estricto sobre `mcpServers["bridge-agents"]` con backup `.bak.<ts>` sin tocar ninguna otra clave), **OpenCode `~/.config/opencode/opencode.json`**, Cursor `~/.cursor/mcp.json`, Grok Build `~/.grok/mcp.json`, Antigravity `~/.gemini/config/mcp_config.json` y Codex (`~/.codex/config.toml`). Si eliges Cursor y `cursor-agent` está en `PATH`, `init` ejecuta automáticamente `cursor-agent mcp enable bridge-agents` (best-effort) para que quede listo al instante.

> **¿Por qué `--env-path` y no `--env-file`?** Node 24 intercepta `--env-file` (y `--env-file=...`) en cualquier posición de `argv`, incluso después del script. Por eso `init` y `doctor` usan `--env-path` con alias `--dotenv`.

### Conectar Gemini (Drive + Gmail)

Importa `docs/gemini-skill/SKILL.md` como skill en tu sesión de Gemini en la nube (por ejemplo `NEON-ORQ`) y ajusta `<slug>` a tu proyecto. `init` deja una copia en `<bridge>/GEMINI-SKILL.md` y **copia al portapapeles la skill completa junto con la carpeta de Drive y el filtro `subject:"[BRIDGE-NEON] <slug-proyecto>/"`**, así que solo abres Gemini y pulsas `Ctrl+V`; la fuente directa siempre está en https://raw.githubusercontent.com/Narizaico-code/bridge-agents/main/docs/gemini-skill/SKILL.md. Las reglas de carpetas, la regla anti-duplicados, la barrera por lote y los contratos JSON están en esa skill; la referencia extendida (catálogo completo de modelos, API, variables de entorno y ejemplos JSON completos) está en `docs/gemini-skill/REFERENCE.md`.

Estructura en Drive (relativa a tu carpeta `bridge/`, sincronizada por Google Drive para escritorio):

```text
bridge/
├── outbox/  inbox/  ingested/  failed/
├── status.json
└── <slug>/
    ├── outbox/      # aquí escribe Gemini las órdenes (un JSON por orden, id único)
    ├── inbox/       # aquí el servidor deja MSG/RES/RET/BATCH
    ├── ingested/    # órdenes ya procesadas
    ├── failed/      # JSON inválido + <archivo>.error.json
    └── status.json
```

Disparadores de Gmail que emite el servidor (opcionales; crea filtros en Gmail):

- Los avisos se envían directo desde tu PC a tu propia cuenta de Gmail (sin servidores intermedios). Crea una Contraseña de Aplicación en https://myaccount.google.com/apppasswords y usa la misma dirección como remitente y destino.
- Filtro recomendado para no recibir spam: `subject:"[BRIDGE-NEON]"` → Omitir Recibidos (Archivar) + No enviar nunca a Spam + etiqueta `Bridge`.
- Relay entre proyectos: `subject:"[BRIDGE-NEON] <slug>/"` (los correos tienen asunto `[BRIDGE-NEON] <slug>/MSG-RELAY-<id>`).
- Pings normales: `subject:"[BRIDGE] <slug>/"` (etiqueta configurable con `BRIDGE_TRIGGER_TAG`; emite `[<tag>] <slug>/MSG-<id>`, `RES-<id>`, `RET-<id>`, `RET-startup-...`, `RET-failed-...`, `BATCH-<batchId>`).

### Cómo funciona

```text
Gemini en la nube (Drive + Gmail)              Tu máquina local (bridge-agents)
  escribe outbox/<archivo>.json ──Drive──────► watcher → cola (pending)
  lee inbox/*.json              ◄──Drive──────  humano aprueba/devuelve en Aduana (127.0.0.1:4310)
  despierta con ping de Gmail   ◄──SMTP───────  dispatcher: WezTerm/CLI, cmd.run, relay, archive
                                                status.json ← telemetría / auditoría de despachos
```

- **Tipos de orden:** `message.send` (prompt a una sesión local o reporte a `NEON-ORQ`), `session.spawn` (abre una sesión CLI nueva, opcionalmente `ephemeral`), `session.archive`, `cmd.run` (PowerShell) y `neon.relay` (entrega un paquete en el `inbox/` de otro proyecto y avisa con `[BRIDGE-NEON]`).
- **Aduana humana siempre disponible:** toda orden entra a la cola y se ve en la Aduana web (pendiente, aprobada, devuelta o rechazada); aprobar y devolver están protegidos contra doble clic (HTTP 409). En el modo AUTO por defecto las órdenes elegibles se auto-aprueban en el backend; puedes pasar a HITL manual con `BRIDGE_AUTO_MODE=false` o el botón AUTO.
- **Lotes y `urgent: false`:** las tareas en paralelo comparten un `batch`; los pings individuales se retienen hasta reunir `expected` respuestas o vencer `timeoutMin`, y entonces se escribe un único `BATCH-<id>.json` y un solo correo. Los reportes normales usan siempre `urgent: false`; `urgent: true` se reserva para bloqueos críticos.
- **Herramientas MCP:** `bridge_send_message`, `bridge_request_session` y `bridge_check_status`. Los agentes locales reportan con `bridge_send_message` (`project="<slug>"`, `urgent: false`). Ninguna herramienta MCP aprueba ni ejecuta comandos: eso es siempre humano.
- **Operación con o sin simulación:** `init` escribe `BRIDGE_DRY_RUN=false` para que el despacho real (WezTerm/SMTP/PowerShell) funcione de inmediato; usa `bridge-agents init --dry-run` o pon `BRIDGE_DRY_RUN=true` en `.env` para simular.

### Modelo de seguridad (actual)

- **El modo AUTO viene activo por defecto.** Las instalaciones nuevas escriben `BRIDGE_AUTO_MODE=true` y el servidor trata `BRIDGE_AUTO_MODE` sin definir como `true`. Las órdenes de `outbox/` pueden auto-aprobarse, pero `cmd.run` sigue protegido: solo se auto-aprueba si `cmd.cwd` está dentro de `BRIDGE_PROJECTS_ROOT` (con `realpath`, bloquea escapes por symlinks/junctions) y el comando pasa `isCmdRunAutoSafe`: prefijo seguro (`mkdir`, `git`, `pnpm`, `node`, `dir`, `ls`, `Get-ChildItem`), sin operadores (`; & | > <`) ni saltos de línea, sin palabras destructivas (`rm`, `rd`, `rmdir`, `del`, `erase`, `remove-item`, `format-`, `reg`) y **sin escapes de ejecución arbitraria** (`node -e/--eval/-p/--print`, `pnpm exec`, `pnpm dlx`, `npx` quedan pendientes). `session.spawn` solo se auto-aprueba si `spawn.repo` existe y está dentro de `BRIDGE_PROJECTS_ROOT`; si no, queda pendiente para aprobación humana. Puedes pasar a HITL manual en cualquier momento con `BRIDGE_AUTO_MODE=false` en `.env` o con el botón AUTO de la Aduana (el cambio aplica en caliente).
- **Fail-closed fuera de loopback.** El servidor solo escucha en `127.0.0.1`. Sin `BRIDGE_ACCESS_TOKEN`, el loopback estrictamente local funciona, pero cualquier petición remota o proxificada (ngrok/Tailscale/proxy con `X-Forwarded-For` externo) recibe **HTTP 403**, y el WebSocket `/ws` aplica la misma regla. Con token, las peticiones no locales deben enviar `X-Bridge-Token: <token>`, `Authorization: Bearer <token>` o la cookie `bridge_access` que se obtiene en `/access`.
- **Túneles y acceso remoto.** El lanzador oculto legado `scripts/start-hidden.ps1` conserva `BRIDGE_ENABLE_NGROK=false` como opt-in y nunca levanta ngrok si `BRIDGE_ACCESS_TOKEN` está vacío. El servidor integrado (`start`/`index.js`) intenta el túnel ngrok automático cuando `BRIDGE_NGROK` no es `false` y ngrok está disponible (o se fuerza con `BRIDGE_NGROK=true`), reutilizando un túnel activo hacia el puerto configurado sin duplicar procesos; si ngrok falta o no tiene authtoken nunca truena el servidor e imprime una línea con `winget install --id Ngrok.Ngrok --exact` y `ngrok config add-authtoken <token>`. Usa `BRIDGE_NGROK=false` para apagarlo. El enlace se expone como `ngrokUrl` en `/api/config` y como badge copiable en la barra superior de la Aduana. Las peticiones remotas siguen sujetas al fail-closed con token.
- **Endurecimiento del modo AUTO.** Con `BRIDGE_AUTO_MODE=true`, las órdenes de `outbox/` pueden auto-aprobarse, pero `cmd.run` solo se auto-aprueba si `cmd.cwd` está dentro de `BRIDGE_PROJECTS_ROOT` (con `realpath`, bloquea escapes por symlinks/junctions) y el comando pasa `isCmdRunAutoSafe`: prefijo seguro (`mkdir`, `git`, `pnpm`, `node`, `dir`, `ls`, `Get-ChildItem`), sin operadores (`; & | > <`) ni saltos de línea, sin palabras destructivas (`rm`, `rd`, `rmdir`, `del`, `erase`, `remove-item`, `format-`, `reg`) y **sin escapes de ejecución arbitraria** (`node -e/--eval/-p/--print`, `pnpm exec`, `pnpm dlx`, `npx` quedan pendientes). `session.spawn` solo se auto-aprueba si `spawn.repo` existe y está dentro de `BRIDGE_PROJECTS_ROOT`; si no, queda pendiente para aprobación humana.
- **Límites honestos:** la allowlist **no** es una sandbox. La aprobación manual no aplica ni la allowlist ni la restricción de `cwd`. Trata cada `cmd.run` como ejecución de código local y revísalo antes de aprobar. `GET /api/config`, `/api/telemetry` y `status.json` exponen rutas y actividad (sin contraseñas): no los compartas públicamente.
- **Rutas y secretos.** Las rutas de adjuntos se validan contra traversal/symlinks (`resolveInside`/`isPathInside`), los slugs e IDs se validan, y `.env`, `data/`, logs, briefs y archivos `.pem`/`.key` están ignorados por git. Nunca pongas contraseñas, tokens ni claves API en `body`, `title`, notas ni adjuntos de Drive. Los tests generan su certificado SMTP autofirmado en tiempo de ejecución con `node:crypto` (`test-helpers/smtp-cert.js`); no hay fixtures `.pem` estáticos en el repositorio.

### Compatibilidad

- **Windows primero hoy.** Experiencia completa en Windows 10/11 con WezTerm, PowerShell y Google Drive para escritorio: inyección en panes (`wezterm cli`), `cmd.exe /k`, respaldos `wt.exe`/PowerShell, `cmd.run` con PowerShell, lanzador oculto y scripts de watchdog (`.ps1`/`.vbs`) y descubrimiento de sesiones de los CLIs instalados.
- **Hoja de ruta para Linux.** El núcleo ya es portable: servidor Express/WebSocket, watcher de Drive, servidor MCP (stdio), CLI `init`/`start`/`doctor`/`mcp`/`autostart`, detección de carpeta de Drive y tests corren sobre Node.js ≥ 22.13. El autostart de Windows es solo para Windows (`autostart status` lo marca como no soportado en otros sistemas). Lo que falta para Linux es el despacho a terminales: adaptar `src/wezterm.js`, `src/cmd-run.js`, `src/launch-plan.js` y el verificador de arranque a `tmux`/`xterm`/`bash` en lugar de `cmd.exe`/`powershell.exe`/`wt.exe`. Mientras tanto, `bridge-agents doctor` muestra la compatibilidad Linux/macOS como nota informativa y el despacho a panes fuera de Windows es experimental; el servidor, MCP, watcher y la Aduana sí funcionan.
- **macOS:** mismo estado que Linux (la detección de Drive soporta `~/Library/CloudStorage/GoogleDrive-*`; adaptadores de terminal pendientes).

### Requisitos

| Requisito | Detalle |
|---|---|
| Windows 10/11 (despacho completo) | WezTerm, PowerShell, `cmd.exe`; en Linux/macOS solo el núcleo por ahora. |
| Node.js ≥ 22.13 | El CLI lo valida al arrancar (`bridge-agents` sale con código 1 en versiones anteriores y muestra `winget install --id OpenJS.NodeJS.LTS --exact` / https://nodejs.org). Necesario para `node:sqlite` y `node --test`. |
| pnpm | Gestor de paquetes para desarrollo local (`pnpm start`, `pnpm test`). |
| WezTerm | Terminal principal (`wezterm cli spawn/send-text/get-text`). Respaldos: `wezterm start`, `wt.exe`, `powershell.exe`. |
| Google Drive para escritorio | Sincroniza `bridge/` (outbox, inbox, ingested, failed, `status.json`) entre Gemini en la nube y tu máquina. |
| Gmail + contraseña de aplicación | Pings SMTP (`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587` o `465`). Activa 2FA y crea una App Password. |
| CLIs de agentes en `PATH` | `opencode`, `claude`, `grok`, `agy`, `cursor-agent`, `codex`, `gemini` — según las herramientas que uses. |

### Desarrollo y pruebas

```bash
pnpm start        # node index.js
pnpm dev          # node --watch index.js
pnpm test         # node --test (runner nativo, sin dependencias extra de test)
pnpm mcp          # node mcp/server.js
npm pack --dry-run
```

Los tests usan mocks locales de WezTerm, SMTP y PowerShell; no necesitan Google Drive real, WezTerm real ni credenciales. El empaquetado está acotado por la lista `files` de `package.json`, así que `npm pack --dry-run` excluye `.env`, `data/`, tests, briefs y `docs/public-release/`.

### Documentación

- [`docs/gemini-skill/SKILL.md`](docs/gemini-skill/SKILL.md) — skill operativa/contratos para Gemini en la nube (estructura de Drive, regla anti-duplicados, lote + `urgent: false`, contratos JSON de órdenes, lectura de `inbox/`, herramientas MCP, errores frecuentes).
- [`docs/gemini-skill/REFERENCE.md`](docs/gemini-skill/REFERENCE.md) — referencia extendida: catálogo completo de modelos/efforts, ejemplos JSON completos, endpoints de API/WebSocket y variables de entorno.
- [`docs/mcp-config-ejemplos.json`](docs/mcp-config-ejemplos.json) — ejemplos de configuración MCP manual para Claude Code, OpenCode, Cursor, Grok Build, Antigravity y Codex CLI.
- [`.env.example`](.env.example) — lista comentada de todas las variables de entorno y sus valores por defecto.

### Licencia

ISC (ver `license` en `package.json`).
