'use strict';

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { parseEnvText } from '../src/cli/env-file.js';
import { parseInitArgs, runInit } from '../src/cli/init.js';
import {
  checkNodeVersion,
  detectPrerequisites,
  ensurePrerequisites,
  findGoogleDriveExecutable,
  NODE_INSTALL_COMMAND,
  PREREQ_TARGETS,
} from '../src/cli/prereqs.js';

const temps = [];
const tempDir = (label = 'bridge-b5-') => {
  const dir = mkdtempSync(path.join(os.tmpdir(), label));
  temps.push(dir);
  return dir;
};
function collector() {
  let text = '';
  return {
    write(chunk) { text += String(chunk); return true; },
    get text() { return text; },
  };
}
function mockRunner(options = {}) {
  const { wezterm = false, winget = true } = options;
  const calls = [];
  const runner = (command, args = []) => {
    calls.push({ command, args });
    if ((command === 'where' || command === 'which') && args[0] === 'wezterm') {
      return { ok: wezterm, stdout: wezterm ? 'C:\\Program Files\\WezTerm\\wezterm.exe\n' : '', stderr: '' };
    }
    if (command === 'where' && args[0] === 'winget') {
      return { ok: winget, stdout: winget ? 'C:\\Windows\\System32\\winget.exe\n' : '', stderr: '' };
    }
    if (command === 'winget' && args[0] === 'install') {
      return { ok: true, stdout: 'Successfully installed\n', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: '' };
  };
  return { runner, calls };
}
after(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }); });

test('checkNodeVersion: rechaza <22.13 con aviso bilingüe y acepta >=22.13', () => {
  for (const version of ['22.13.0', 'v22.13.0', '22.13.1', '24.22.2']) {
    const result = checkNodeVersion(version);
    assert.equal(result.ok, true, version);
    assert.equal(result.required, '22.13.0');
  }
  for (const version of ['20.11.0', '22.12.9', 'v21.9.9', 'bad']) {
    const result = checkNodeVersion(version);
    assert.equal(result.ok, false, version);
    assert.equal(result.required, '22.13.0');
    assert.match(result.message, /requires Node\.js >= 22\.13\.0/);
    assert.match(result.message, /requiere Node\.js >= 22\.13\.0/);
    assert.ok(result.message.includes(version));
    assert.ok(result.message.includes(NODE_INSTALL_COMMAND));
    assert.match(result.message, /https:\/\/nodejs\.org/);
  }
});

test('detección: Drive/WezTerm faltantes, Drive por carpeta y por GoogleDriveFS.exe, WezTerm presente', () => {
  const home = tempDir();
  const programFiles = tempDir();
  const empty = mockRunner();
  const missing = detectPrerequisites({
    home, platform: 'win32', env: { ProgramFiles: programFiles },
    detectRoots: () => [], runner: empty.runner, nodeVersion: '24.22.2',
  });
  assert.equal(missing.node.ok, true);
  assert.equal(missing.drive.found, false);
  assert.equal(missing.wezterm.found, false);
  assert.equal(missing.winget.available, true);
  assert.ok(empty.calls.some((call) => call.command === 'where' && call.args[0] === 'wezterm'));
  assert.equal(empty.calls.some((call) => call.command === 'winget'), false);

  const driveFolder = path.join(home, 'Google Drive');
  mkdirSync(driveFolder, { recursive: true });
  const present = mockRunner({ wezterm: true });
  const folderFound = detectPrerequisites({
    home, platform: 'win32', env: { ProgramFiles: programFiles },
    runner: present.runner, nodeVersion: '24.22.2',
  });
  assert.equal(folderFound.drive.found, true);
  assert.ok(folderFound.drive.roots.includes(driveFolder));
  assert.equal(folderFound.wezterm.found, true);
  assert.match(folderFound.wezterm.path, /wezterm\.exe/i);

  const exeDir = path.join(programFiles, 'Google', 'Drive File Stream');
  mkdirSync(exeDir, { recursive: true });
  const exePath = path.join(exeDir, 'GoogleDriveFS.exe');
  writeFileSync(exePath, 'fake');
  const exeFound = detectPrerequisites({
    home: tempDir(), platform: 'win32', env: { ProgramFiles: programFiles },
    detectRoots: () => [], runner: empty.runner, nodeVersion: '24.22.2',
  });
  assert.equal(exeFound.drive.found, true);
  assert.equal(exeFound.drive.executable, exePath);
  assert.equal(findGoogleDriveExecutable({ platform: 'linux', env: { ProgramFiles: programFiles } }), null);
});

test('instalación opcional interactiva: aviso [y/N], impacto y runner mockeado (cero winget real)', async () => {
  const home = tempDir();
  const programFiles = tempDir();
  const { runner, calls } = mockRunner({ wezterm: false, winget: true });
  const questions = [];
  const out = collector();
  const report = await ensurePrerequisites({
    output: out,
    interactive: true,
    platform: 'win32',
    home,
    env: { ProgramFiles: programFiles },
    detectRoots: () => [],
    runner,
    ask: async (question) => { questions.push(question); return 'y'; },
  });
  assert.deepEqual(report.installed, ['drive', 'wezterm']);
  assert.equal(questions.length, 2);
  for (const question of questions) assert.match(question, /\[y\/N\]/);
  const installs = calls.filter((call) => call.command === 'winget');
  assert.equal(installs.length, 2);
  assert.deepEqual(installs[0].args, PREREQ_TARGETS.drive.args);
  assert.deepEqual(installs[1].args, PREREQ_TARGETS.wezterm.args);
  assert.match(out.text, /Google Drive Desktop/);
  assert.match(out.text, /WezTerm/);
  assert.match(out.text, /Impacto \/ Impact/);
  assert.match(out.text, /instalado \/ installed/);
});

test('--yes y --skip-install nunca preguntan ni invocan winget; Linux/macOS o sin winget muestran manual', async () => {
  const home = tempDir();
  const programFiles = tempDir();
  const base = {
    platform: 'win32', home, env: { ProgramFiles: programFiles }, detectRoots: () => [],
  };

  const nonInteractive = mockRunner({ wezterm: false, winget: true });
  const outYes = collector();
  const yesReport = await ensurePrerequisites({
    ...base, output: outYes, interactive: false, skipInstall: false,
    runner: nonInteractive.runner,
    ask: async () => { throw new Error('no debe preguntar en --yes'); },
  });
  assert.equal(nonInteractive.calls.some((call) => call.command === 'winget'), false);
  assert.equal(yesReport.installed.length, 0);
  assert.equal(yesReport.warnings.length, 2);
  assert.ok(outYes.text.includes(PREREQ_TARGETS.drive.manualUrl));
  assert.ok(outYes.text.includes(PREREQ_TARGETS.wezterm.command));

  const skipped = mockRunner({ wezterm: false, winget: true });
  const outSkip = collector();
  await ensurePrerequisites({
    ...base, output: outSkip, interactive: true, skipInstall: true,
    runner: skipped.runner,
    ask: async () => { throw new Error('no debe preguntar con --skip-install'); },
  });
  assert.equal(skipped.calls.some((call) => call.command === 'winget'), false);

  const linux = mockRunner({ wezterm: false, winget: false });
  const outLinux = collector();
  const linuxReport = await ensurePrerequisites({
    output: outLinux, interactive: true, platform: 'linux', home, env: {},
    detectRoots: () => [], runner: linux.runner,
    ask: async () => { throw new Error('Linux no debe preguntar winget'); },
  });
  assert.equal(linuxReport.installed.length, 0);
  assert.equal(linux.calls.some((call) => call.command === 'winget'), false);
  assert.deepEqual(linuxReport.manual.map((item) => item.key), ['drive', 'wezterm']);
  assert.ok(outLinux.text.includes('Sistema no Windows / non-Windows system'));
  assert.ok(outLinux.text.includes(PREREQ_TARGETS.drive.manualUrl));

  const noWinget = mockRunner({ wezterm: false, winget: false });
  const outNoWinget = collector();
  const manualReport = await ensurePrerequisites({
    ...base, output: outNoWinget, interactive: true, skipInstall: false,
    runner: noWinget.runner,
    ask: async () => { throw new Error('sin winget no debe preguntar'); },
  });
  assert.equal(noWinget.calls.some((call) => call.command === 'winget'), false);
  assert.equal(manualReport.manual.length, 2);
  assert.match(outNoWinget.text, /winget no disponible \/ winget not available/);
});

test('init: BRIDGE_DRY_RUN=false por defecto, --dry-run escribe true y --skip-install no invoca winget', async () => {
  assert.equal(parseInitArgs([]).dryRun, false);
  assert.equal(parseInitArgs([]).skipInstall, false);
  const flags = parseInitArgs(['--dry-run', '--skip-install']);
  assert.equal(flags.dryRun, true);
  assert.equal(flags.skipInstall, true);

  const work = tempDir('bridge-b5-init-');
  const programFiles = tempDir();
  const common = (envName) => [
    '--yes', '--skip-install', '--drive-dir', path.join(work, 'drive'),
    '--projects-root', path.join(work, 'proj'), '--env-path', path.join(work, envName),
    '--base-dir', path.join(work, 'home'), '--agents', 'none',
  ];
  mkdirSync(path.join(work, 'home'), { recursive: true });

  const mockClipboard = async () => ({ ok: true, method: 'mock' });
  const real = mockRunner({ wezterm: false, winget: true });
  const r1 = await runInit(common('.env'), {
    cwd: work, output: collector(), platform: 'win32', home: path.join(work, 'home'),
    env: { ProgramFiles: programFiles }, detectRoots: () => [], runner: real.runner,
    copyToClipboard: mockClipboard,
  });
  assert.equal(r1.ok, true);
  assert.equal(real.calls.some((call) => call.command === 'winget'), false);
  const vars1 = parseEnvText(readFileSync(path.join(work, '.env'), 'utf8'));
  assert.equal(vars1.BRIDGE_DRY_RUN, 'false');

  const dry = mockRunner({ wezterm: false, winget: true });
  const r2 = await runInit([...common('.env.dry'), '--dry-run'], {
    cwd: work, output: collector(), platform: 'win32', home: path.join(work, 'home'),
    env: { ProgramFiles: programFiles }, detectRoots: () => [], runner: dry.runner,
    copyToClipboard: mockClipboard,
  });
  assert.equal(r2.ok, true);
  const vars2 = parseEnvText(readFileSync(path.join(work, '.env.dry'), 'utf8'));
  assert.equal(vars2.BRIDGE_DRY_RUN, 'true');
  assert.equal(dry.calls.some((call) => call.command === 'winget'), false);
});
