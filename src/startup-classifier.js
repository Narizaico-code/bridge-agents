'use strict';

// P3-05 · Clasificación pura de la pantalla de un pane: prompts de confianza,
// Enter pendiente, errores de CLI y trabajo real. Vive aparte del verificador
// con timers para poder probarse sin relojes ni procesos.

const ANSI_RE = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
const OSC_RE = /\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g;

export function stripAnsi(text) {
  return String(text ?? '').replace(OSC_RE, '').replace(ANSI_RE, '').replace(/\u0008/g, '');
}

const TRUST_RULES = [
  {
    reason: 'confirmación de carpeta',
    re: /do you trust|trust (this|the) (folder|directory|files)|yes,?\s*proceed|no,?\s*exit/i,
  },
  {
    reason: 'permiso de herramienta',
    re: /allow (once|always|this)|always allow|permission (required|needed)|approve this|do you want to (allow|proceed)|yes,? and don'?t ask/i,
  },
  {
    reason: 'login del CLI',
    re: /select login method|use api key|enter your api key|log ?in with|sign in with|authenticate with/i,
  },
  {
    reason: 'confirmación pendiente',
    re: /press enter to continue|press enter to|continue\?/i,
  },
];

const CLI_ERROR_RE = /command not found|is not recognized|no se reconoce|ENOENT|no such file or directory|cannot find module|module not found|permission denied|access is denied|fatal error|fatal:|segmentation fault|unhandled (error|exception)|traceback \(most recent call last\)|failed to connect to socket|no such pane|unknown pane|pane \d+ not found|pane.*does not exist/i;

const WORKING_RE = /thinking|working|generating\.\.\.|running|reading|searching|analyzing|esc to interrupt|read\(|edit\(|bash\(|write\(|grep\(|glob\(|task\(|⏺|✓|✔|⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏|bypassing permissions/i;

const CHROME_RE = /for shortcuts|esc to interrupt|shift\+tab|ctrl\+[a-z]|alt\+[a-z]|tab to|enter to|\/help|accept edits|auto-?accept|bypass(?:ing)? permissions|context left|tokens|model:|·\s*\d|^\s*[│─═╭╮╰╯▁▔]+\s*$|^\s*[\d.%]+\s*$/i;

const LOADING_RE = /loading|starting|initializing|cargando|iniciando|warming up|preparando/i;

function compact(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function clip(text, max = 140) {
  const value = compact(text);
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// El prompt enviado se dibuja en el input y puede contener textos que parecen
// avisos ("Do you trust…", "Yes, proceed"). Se descartan las líneas que son
// eco del prompt antes de buscar bloqueos, para no reportar un falso positivo.
function withoutPromptEcho(text, promptSnippet) {
  const full = compact(promptSnippet);
  if (full.length < 8) return String(text ?? '');
  return String(text ?? '')
    .split('\n')
    .filter((line) => {
      const value = compact(line).replace(/^[>›❯$#]\s*/, '');
      return value.length < 8 || !full.includes(value);
    })
    .join('\n');
}

function matchTrust(tail) {
  for (const rule of TRUST_RULES) {
    if (rule.re.test(tail)) return rule.reason;
  }
  return '';
}

function matchCliError(tail) {
  // Solo las últimas líneas cuentan: si el CLI siguió produciendo salida
  // después de un mensaje de error, no está clavado en el arranque.
  const lines = tail.split('\n').map((line) => line.trim()).filter(Boolean).slice(-3);
  for (const clean of lines.reverse()) {
    if (CLI_ERROR_RE.test(clean)) return clip(clean, 110);
  }
  return '';
}

// Compara las líneas significativas nuevas frente al baseline; un redibujado
// de la TUI no cuenta como avance, pero una respuesta o llamada sí.
function newOutput(baseline, current) {
  const clean = (line) => compact(line);
  const seen = new Set(
    String(baseline ?? '')
      .split('\n')
      .map(clean)
      .filter((line) => line && !CHROME_RE.test(line)),
  );
  let count = 0;
  let chars = 0;
  const fresh = [];
  for (const raw of String(current ?? '').split('\n')) {
    const line = clean(raw);
    if (!line || CHROME_RE.test(line) || seen.has(line)) continue;
    count += 1;
    chars += line.length;
    fresh.push(line);
  }
  return { count, chars, text: fresh.join('\n') };
}

// Localiza el eco completo del prompt enviado dentro de la pantalla. Devuelve
// dónde empieza y dónde termina, tolerando el reencuadre de la TUI.
function locateEcho(flatText, prompt) {
  const full = compact(prompt);
  if (full.length < 8) return null;
  const probe = full.slice(0, Math.min(200, full.length));
  const at = flatText.lastIndexOf(probe);
  if (at < 0) return null;
  let end = at + probe.length;
  let index = probe.length;
  while (index < full.length && end < flatText.length && flatText[end] === full[index]) {
    end += 1;
    index += 1;
  }
  return { at, end };
}

function detectPendingEnter(current, baseline, promptSnippet) {
  const flatCurrent = compact(current);
  const flatBaseline = compact(baseline);
  const echo = locateEcho(flatCurrent, promptSnippet);
  if (!echo) return '';
  const baseEcho = locateEcho(flatBaseline, promptSnippet);
  const isNew = !baseEcho || baseEcho.at !== echo.at || flatCurrent.length > flatBaseline.length;
  if (!isNew) return '';
  const after = flatCurrent.slice(echo.end).trim();
  if (after.length > 90) return '';
  if (WORKING_RE.test(after)) return '';
  if (after && !CHROME_RE.test(after)) return '';
  return 'Enter pendiente: el prompt quedó escrito sin enviar';
}

function blocked(blockType, reason) {
  return { status: 'blocked_startup', blockType, reason };
}

// Función pura: clasifica la pantalla actual del pane frente al baseline.
export function classifyPaneOutput(baselineText, currentText, options = {}) {
  const current = stripAnsi(currentText).replace(/\r/g, '').replace(/[ \t]+$/gm, '');
  const baseline = stripAnsi(baselineText).replace(/\r/g, '');

  if (options.paneError === true) {
    return blocked('cli_error', `Pane inaccesible: ${clip(options.errorText || 'sin detalle', 100)}`);
  }

  const visible = withoutPromptEcho(current, options.promptSnippet);
  const fresh = newOutput(baseline, visible);
  // Salida nueva de trabajo manda sobre avisos viejos del scrollback.
  if (fresh.count > 0 && WORKING_RE.test(fresh.text)) {
    return { status: 'working', blockType: null, reason: 'El CLI ya produce salida de trabajo' };
  }

  // agy dibuja su diálogo arriba del pane: las filas vacías de abajo no cuentan.
  const tail = visible.trimEnd().split('\n').slice(-18).join('\n');
  const cliError = matchCliError(tail);
  if (cliError) return blocked('cli_error', `Error de CLI: ${cliError}`);

  const trust = matchTrust(tail);
  if (trust) return blocked('trust_prompt', trust);

  const pending = detectPendingEnter(current, baseline, options.promptSnippet);
  if (pending) return blocked('pending_enter', pending);

  const flat = compact(current);
  const flatBaseline = compact(baseline);
  if (!flat) return { status: 'starting', blockType: null, reason: 'Pantalla vacía: el CLI aún no dibuja' };

  // Si el eco del prompt cambió y después hay salida real, el CLI aceptó el
  // envío y ya está trabajando (aunque el baseline ya tuviera ese mismo texto).
  const echo = options.promptSnippet ? locateEcho(flat, options.promptSnippet) : null;
  if (echo && flat !== flatBaseline) {
    const after = flat.slice(echo.end).trim();
    if (after && !CHROME_RE.test(after)) {
      return { status: 'working', blockType: null, reason: 'El prompt fue aceptado y produjo salida' };
    }
  }

  if (fresh.chars >= 160 || (fresh.count >= 2 && fresh.chars >= 60)) {
    return { status: 'working', blockType: null, reason: 'La salida avanzó desde el envío' };
  }

  if (!compact(baseline)) {
    return { status: 'starting', blockType: null, reason: LOADING_RE.test(tail) ? 'CLI cargando' : 'El CLI aún no dibuja su pantalla' };
  }
  return { status: 'starting', blockType: null, reason: 'Sin nueva salida desde el envío' };
}
