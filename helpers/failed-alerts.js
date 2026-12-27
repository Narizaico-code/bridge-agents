'use strict';

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { projectBase } from './project.js';

// P3-11: ningún archivo llega a failed/ en silencio. Junto al JSON inválido se
// deja <nombre>.error.json y se avisa al inbox del proyecto con RET-failed-*.
// El ping SMTP se limita por proyecto para no inundar en una ráfaga de Drive.
const lastPingByProject = new Map();
const DEFAULT_THROTTLE_MS = 60000;
let lastStamp = 0;

function nextStamp() {
  const now = Date.now();
  lastStamp = now > lastStamp ? now : lastStamp + 1;
  return lastStamp;
}

function throttleMsOf(deps) {
  const configured = Number(
    deps?.config?.bridge?.failedAlertThrottleMs ??
      process.env.BRIDGE_FAILED_ALERT_THROTTLE_MS ??
      DEFAULT_THROTTLE_MS,
  );
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_THROTTLE_MS;
}

function pingThrottled(deps, key, throttleMs, at) {
  if (throttleMs <= 0) return false;
  const previous = lastPingByProject.get(key);
  if (previous != null && at - previous < throttleMs) return true;
  lastPingByProject.set(key, at);
  return false;
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2), 'utf8');
  return file;
}

// Dest puede incluir el prefijo <ts>- cuando failed/ ya tenía ese nombre.
export async function reportFailedFile({
  deps,
  driveDir,
  project = '',
  name,
  dest,
  reason,
  size,
  attempts,
  failedAt = new Date().toISOString(),
}) {
  const result = { errorFile: '', alertFile: '', ping: null };
  if (!driveDir || !dest) return result;
  try {
    result.errorFile = await writeJson(`${dest}.error.json`, {
      file: name,
      project: String(project || ''),
      reason: String(reason || 'inválido'),
      size: Number.isFinite(size) ? size : null,
      attempts: Number.isFinite(attempts) ? attempts : 0,
      failedAt,
    });
  } catch (error) {
    console.error(`Drive | error.json de ${name}: ${error.message}`);
  }

  const stamp = nextStamp();
  const prefix = project ? `${project}/` : '';
  const alertId = `RET-failed-${stamp}`;
  try {
    const inbox = path.join(projectBase(driveDir, project), 'inbox');
    result.alertFile = await writeJson(path.join(inbox, `${alertId}.json`), {
      id: alertId,
      kind: 'drive.failed',
      status: 'failed',
      project: String(project || ''),
      file: name,
      reason: String(reason || 'inválido'),
      size: Number.isFinite(size) ? size : null,
      attempts: Number.isFinite(attempts) ? attempts : 0,
      failedAt,
      createdAt: new Date().toISOString(),
      urgent: true,
    });
  } catch (error) {
    console.error(`Drive | alerta ${alertId}: ${error.message}`);
  }

  const sendPing = deps?.dispatcher?.sendPing || deps?.sendPing;
  const throttleMs = throttleMsOf(deps);
  const key = `${driveDir}|${project || ''}`;
  if (typeof sendPing === 'function' && !pingThrottled(deps, key, throttleMs, Date.now())) {
    try {
      result.ping = await sendPing({
        subject: `${prefix}${alertId}`,
        text: `RET failed · ${project || 'raiz'} · ${name} · ${reason || 'inválido'}`,
      });
    } catch (error) {
      result.ping = { delivered: false, error: error.message };
    }
  }
  return result;
}
