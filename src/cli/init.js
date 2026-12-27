'use strict';

import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { defaultHomeEnvFile } from '../../configs/load-env.js';
import { ensureBridgeStructure, validateProjectSlug } from './drive-detect.js';
import { generateAccessToken, readEnvFile, writeEnvFile } from './env-file.js';
import {
  AGENT_NAMES,
  detectInstalledAgents,
  installMcp,
  parseAgents,
  selectAgentsInteractive,
} from './mcp-installer.js';
import { applyPrerequisitesPlan, planPrerequisites } from './prereqs.js';
import { parseInitArgs } from './init-args.js';
import { enableAutostart } from './autostart.js';
import { copyToClipboard } from './clipboard.js';
import { getMcpLauncherPath } from './mcp-launcher.js';
import {
  GEMINI_SKILL_SOURCE,
  GMAIL_APP_PASSWORD_URL,
  INIT_HELP,
  InitCancelledError,
  buildGeminiBlock,
  isCancellation,
  writeClosing,
} from './init-content.js';

export {
  GEMINI_SKILL_SOURCE,
  GEMINI_SKILL_URL,
  GMAIL_APP_PASSWORD_URL,
  INIT_HELP,
} from './init-content.js';
export { parseInitArgs } from './init-args.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function runInit(argv = [], context = {}) {
  const output = context.output || process.stdout;
  const input = context.input || process.stdin;
  const cwd = path.resolve(context.cwd || process.cwd());
  const home = context.home || os.homedir();
  const platform = context.platform || process.platform;
  const options = parseInitArgs(argv);
  if (options.help) {
    output.write(INIT_HELP);
    return { help: true, ok: true };
  }

  // Nunca escribir .env en process.cwd(): por defecto vive en ~/.bridge-agents/.env
  const envFile = options.envFile
    ? path.resolve(cwd, options.envFile)
    : defaultHomeEnvFile(home);
  const baseDir = path.resolve(cwd, options.baseDir || home);
  const existing = readEnvFile(envFile);
  const old = existing.vars;
  const interactive = !options.yes;
  const customAsk = typeof context.ask === 'function' ? context.ask : null;
  const useRl = interactive && !customAsk;
  const terminal = Boolean(input.isTTY && output.isTTY);

  let rl = null;
  let pendingLines = [];
  let lineWaiters = [];
  let lineClosed = false;
  let cancelled = false;

  const triggerCancel = () => {
    if (cancelled) return;
    cancelled = true;
    while (lineWaiters.length) lineWaiters.shift().reject(new InitCancelledError());
    pendingLines = [];
    if (rl) {
      try { rl.close(); } catch { /* ya cerrado */ }
      rl = null;
    }
  };
  const openRl = () => {
    if (!useRl) return null;
    pendingLines = [];
    lineWaiters = [];
    lineClosed = false;
    const iface = createInterface({ input, output, terminal });
    if (typeof input.resume === 'function') input.resume();
    iface.on('line', (line) => {
      if (lineWaiters.length) lineWaiters.shift().resolve(line);
      else pendingLines.push(line);
    });
    iface.on('close', () => {
      lineClosed = true;
      while (lineWaiters.length) lineWaiters.shift().reject(new InitCancelledError());
    });
    iface.on('SIGINT', () => triggerCancel());
    return iface;
  };
  const closeRl = () => {
    if (rl) {
      try { rl.close(); } catch { /* ya cerrado */ }
      rl = null;
    }
    pendingLines = [];
    lineWaiters = [];
    lineClosed = false;
  };
  const nextLine = () => {
    if (pendingLines.length) return Promise.resolve(pendingLines.shift());
    if (cancelled || lineClosed) return Promise.reject(new InitCancelledError());
    return new Promise((resolve, reject) => {
      lineWaiters.push({ resolve, reject });
    });
  };
  const onProcessSigint = () => triggerCancel();
  rl = openRl();
  if (interactive) process.on('SIGINT', onProcessSigint);

  const askRaw = async (prompt) => {
    if (cancelled) throw new InitCancelledError();
    if (customAsk) {
      try {
        const value = await customAsk(prompt);
        if (cancelled) throw new InitCancelledError();
        return String(value ?? '');
      } catch (error) {
        if (isCancellation(error)) throw new InitCancelledError();
        throw error;
      }
    }
    if (!rl) return '';
    output.write(prompt);
    try {
      const line = await nextLine();
      return String(line ?? '');
    } catch (error) {
      if (isCancellation(error)) throw new InitCancelledError();
      throw error;
    }
  };
  const ask = async (question, fallback = '') => {
    const suffix = fallback !== '' ? ` [${fallback}]` : '';
    const answer = String(await askRaw(`${question}${suffix}: `)).trim();
    return answer === '' ? fallback : answer;
  };

  let driveDir = '';
  let projectsRoot = '';
  let slug = '';
  let selectedAgents = [];
  let envResult = null;
  try {
    const prereqPlan = await planPrerequisites({
      output,
      ask,
      interactive: false,
      skipInstall: options.skipInstall,
      platform,
      env: context.env,
      home,
      runner: context.runner,
      nodeVersion: context.nodeVersion,
      detectRoots: context.detectRoots,
      existsSync: context.existsSync,
    });

    const savedDrive = old.BRIDGE_DRIVE_DIR ? path.resolve(cwd, old.BRIDGE_DRIVE_DIR) : '';
    driveDir = options.driveDir
      ? path.resolve(cwd, options.driveDir)
      : savedDrive || path.join(home, 'Google-Drive', 'bridge');

    const savedProjects = old.BRIDGE_PROJECTS_ROOT ? path.resolve(cwd, old.BRIDGE_PROJECTS_ROOT) : '';
    projectsRoot = options.projectsRoot
      ? path.resolve(cwd, options.projectsRoot)
      : savedProjects || path.join(home, 'Proyectos');

    slug = options.slug ?? '';
    if (slug) {
      const check = validateProjectSlug(slug);
      if (!check.ok) throw new Error(check.error);
      slug = check.value;
    }

    let portValue = options.port ?? old.PORT ?? '4310';
    const port = Number(portValue);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Puerto inválido: ${portValue}`);
    }
    const apiUrl = `http://127.0.0.1:${port}`;

    const oldToken = old.BRIDGE_ACCESS_TOKEN || '';
    const remote = options.remote !== false;
    const accessToken = remote ? (options.token || oldToken || generateAccessToken()) : '';

    let email = options.email ?? old.SMTP_USER ?? '';
    let smtpPass = options.smtpPass ?? old.SMTP_PASS ?? '';
    if (interactive) {
      if (options.email === undefined) {
        output.write('\nPaso 1/3 · Correo de Gmail: se usa directo desde tu PC a tu propio Gmail para despertar a Gemini. Enter para omitir si solo pruebas en local.\n');
        email = await ask('Correo de Gmail', old.SMTP_USER || '');
      }
      if (email) {
        output.write(`Paso 2/3 · Contraseña de Aplicación de 16 letras (créala en ${GMAIL_APP_PASSWORD_URL}).\n`);
        if (options.smtpPass === undefined) {
          const answer = await ask('Contraseña de Aplicación de 16 letras', '');
          smtpPass = answer || smtpPass;
        }
      } else {
        smtpPass = '';
      }
    }
    if (!email) smtpPass = '';
    const smtpTo = email;

    const updates = {
      PORT: String(port),
      BRIDGE_DRIVE_DIR: driveDir,
      BRIDGE_PROJECTS_ROOT: projectsRoot,
      BRIDGE_DRY_RUN: options.dryRun ? 'true' : 'false',
      BRIDGE_ENABLE_NGROK: options.ngrok ? 'true' : 'false',
      // AUTO activo por defecto en instalaciones nuevas; un false explícito se respeta.
      BRIDGE_AUTO_MODE: old.BRIDGE_AUTO_MODE === 'false' ? 'false' : 'true',
      BRIDGE_ACCESS_TOKEN: accessToken,
      BRIDGE_API_URL: apiUrl,
    };
    if (email) {
      updates.SMTP_HOST = old.SMTP_HOST || 'smtp.gmail.com';
      updates.SMTP_PORT = old.SMTP_PORT || '587';
      updates.SMTP_USER = email;
      updates.SMTP_PASS = smtpPass;
      updates.SMTP_TO = smtpTo;
    }

    if (options.agents !== undefined) {
      selectedAgents = parseAgents(options.agents);
    } else if (interactive) {
      const detected = typeof context.detectAgents === 'function'
        ? context.detectAgents({ platform, env: context.env, home, runner: context.runner })
        : detectInstalledAgents({ platform, env: context.env, home, runner: context.runner });
      if (useRl && terminal) closeRl();
      selectedAgents = await selectAgentsInteractive({
        input,
        output,
        rl,
        detected,
        isTTY: customAsk ? false : terminal,
        question: askRaw,
        platform,
        env: context.env,
        home,
        runner: context.runner,
      });
      if (useRl && terminal) rl = openRl();
    } else {
      selectedAgents = [...AGENT_NAMES];
    }

    applyPrerequisitesPlan(prereqPlan, {
      output,
      platform,
      runner: context.runner,
    });

    const structure = ensureBridgeStructure(driveDir, { projectSlug: slug });

    const skillSource = path.join(repoRoot, ...GEMINI_SKILL_SOURCE.split('/'));
    const skillDest = path.join(driveDir, 'GEMINI-SKILL.md');
    let geminiSkill = { source: skillSource, path: skillDest, status: 'missing-source', copied: false };
    let skillText = '';
    if (existsSync(skillSource)) {
      skillText = readFileSync(skillSource, 'utf8');
      const existed = existsSync(skillDest);
      if (existed && readFileSync(skillDest, 'utf8') === skillText) {
        geminiSkill = { source: skillSource, path: skillDest, status: 'unchanged', copied: false };
      } else {
        copyFileSync(skillSource, skillDest);
        geminiSkill = { source: skillSource, path: skillDest, status: existed ? 'updated' : 'created', copied: true };
      }
    } else {
      output.write(`Aviso: no se encontró ${skillSource}; no se copió GEMINI-SKILL.md.\n`);
    }

    const header = [
      '# bridge-agents · configuración local generada por `bridge-agents init`',
      '# No subas este archivo a git. Reinicia la Aduana tras editarlo.',
    ].join('\n');
    envResult = writeEnvFile(envFile, updates, { header });

    const mcpResults = installMcp({
      agents: selectedAgents,
      baseDir,
      repoRoot,
      apiUrl,
      enableCursor: true,
      runner: context.runner,
      commandExists: typeof context.commandExists === 'function' ? context.commandExists : undefined,
    });
    for (const item of mcpResults) {
      if (item.error) output.write(`MCP ${item.agent}: ${item.status} [${item.error}]\n`);
      if (item.cursorAgent && item.cursorAgent.error) {
        output.write(`MCP cursor: aviso [${item.cursorAgent.error}]\n`);
      }
    }
    const mcpLauncher = getMcpLauncherPath(baseDir);

    let autostart = null;
    if (platform === 'win32' && !options.noAutostart) {
      const autostartHome = options.baseDir ? baseDir : home;
      let realHome = null;
      try {
        realHome = path.resolve(os.homedir());
      } catch {
        realHome = null;
      }
      const isolated = realHome !== null
        && (path.resolve(autostartHome) !== realHome || path.resolve(home) !== realHome);
      const appData = context.appData
        || (isolated ? path.join(autostartHome, 'AppData', 'Roaming') : undefined);
      const enableFn = typeof context.enableAutostart === 'function' ? context.enableAutostart : enableAutostart;
      try {
        autostart = await enableFn({
          platform,
          home: autostartHome,
          env: context.env || process.env,
          port,
          nodePath: context.nodePath,
          packageRoot: repoRoot,
          appData,
          startupDir: context.startupDir,
        });
      } catch (error) {
        autostart = { ok: false, enabled: false, error: error?.message || String(error) };
      }
    }

    const geminiBlock = buildGeminiBlock({
      geminiSkillPath: geminiSkill.path,
      skillSource,
      driveDir,
      slug,
      envFile,
      skillText,
    });
    let clipboard = { ok: false, method: null };
    const copier = typeof context.copyToClipboard === 'function' ? context.copyToClipboard : copyToClipboard;
    try {
      const copied = await copier(geminiBlock, { platform });
      clipboard = copied && typeof copied === 'object'
        ? copied
        : { ok: copied !== false, method: null };
    } catch {
      clipboard = { ok: false, method: null };
    }

    writeClosing(output, { driveDir, envFile, selectedAgents });
    if (autostart?.enabled) {
      output.write('Autostart: bridge-agents quedó configurado para iniciar con Windows (oculto). Quítalo con: bridge-agents autostart disable\n');
    } else if (autostart && autostart.supported !== false && autostart.ok === false) {
      output.write(`Autostart no activado: ${autostart.error || autostart.reason || 'revisa bridge-agents autostart status'}\n`);
    }

    const ok = !mcpResults.some((item) => item.status === 'error');
    return {
      ok,
      envFile,
      backup: envResult.backup,
      env: updates,
      driveDir,
      projectsRoot,
      projectSlug: slug || null,
      structure,
      agents: selectedAgents,
      mcpResults,
      mcpLauncher,
      autostart,
      prerequisites: prereqPlan.report,
      geminiSkill,
      geminiBlock,
      clipboard,
    };
  } catch (error) {
    if (isCancellation(error)) {
      output.write('\nCancelado. No se creó ni modificó ningún archivo.\n');
      return {
        ok: false,
        cancelled: true,
        envFile,
        driveDir: driveDir || null,
        projectsRoot: projectsRoot || null,
        projectSlug: slug || null,
        agents: selectedAgents,
      };
    }
    throw error;
  } finally {
    if (interactive) process.removeListener('SIGINT', onProcessSigint);
    closeRl();
    if (interactive && terminal && typeof input.setRawMode === 'function') {
      try { input.setRawMode(false); } catch { /* stream sin raw mode */ }
    }
  }
}
