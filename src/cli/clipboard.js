'use strict';

import { spawnSync } from 'node:child_process';

function tryCommand(runner, command, args, input, options = {}) {
  try {
    const result = runner(command, args, {
      input,
      windowsHide: true,
      timeout: options.timeoutMs ?? 5000,
    });
    return Boolean(result && !result.error && result.status === 0);
  } catch {
    return false;
  }
}

function copyWindows(text, runner, options) {
  const script = [
    '[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)',
    '$t = [Console]::In.ReadToEnd()',
    'Set-Clipboard -Value $t',
  ].join('; ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const utf8 = Buffer.from(text, 'utf8');
  if (tryCommand(
    runner,
    'powershell',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    utf8,
    options,
  )) {
    return { ok: true, method: 'powershell' };
  }
  // clip.exe conserva acentos si recibe UTF-16LE limpio (sin BOM).
  const utf16 = Buffer.from(text, 'utf16le');
  if (tryCommand(runner, 'clip.exe', [], utf16, options)) {
    return { ok: true, method: 'clip.exe' };
  }
  return { ok: false, method: null };
}

function copyDarwin(text, runner, options) {
  const input = Buffer.from(text, 'utf8');
  if (tryCommand(runner, 'pbcopy', [], input, options)) return { ok: true, method: 'pbcopy' };
  return { ok: false, method: null };
}

function copyLinux(text, runner, options) {
  const input = Buffer.from(text, 'utf8');
  const candidates = [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard']],
    ['xsel', ['--clipboard', '--input']],
  ];
  for (const [command, args] of candidates) {
    if (tryCommand(runner, command, args, input, options)) {
      return { ok: true, method: command };
    }
  }
  return { ok: false, method: null };
}

// Copia texto al portapapeles del sistema sin lanzar errores: si no hay
// portapapeles disponible devuelve { ok: false } y el flujo continúa.
export function copyToClipboard(text, options = {}) {
  const platform = options.platform || process.platform;
  const runner = options.runner || spawnSync;
  const value = String(text ?? '');
  if (!value) return { ok: false, method: null, reason: 'empty' };
  try {
    if (platform === 'win32') return copyWindows(value, runner, options);
    if (platform === 'darwin') return copyDarwin(value, runner, options);
    if (platform === 'linux') return copyLinux(value, runner, options);
    return { ok: false, method: null, reason: 'unsupported-platform' };
  } catch {
    return { ok: false, method: null, reason: 'clipboard-error' };
  }
}
