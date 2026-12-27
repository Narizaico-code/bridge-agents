'use strict';

import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MAX_LOG_BYTES, rotateLogFile } from './log-rotation.js';

// P3-11: cada intento de ping SMTP queda en data/pings.log (JSONL). El archivo
// se rota con el helper de P3-10 antes de pasar de 2 MB; nunca tumba el envío.
export async function logPingAttempt({
  dataDir,
  entry,
  maxBytes = DEFAULT_MAX_LOG_BYTES,
} = {}) {
  if (!dataDir) return '';
  const file = path.join(dataDir, 'pings.log');
  try {
    await mkdir(dataDir, { recursive: true });
    await rotateLogFile({ file, maxBytes });
    await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
    return file;
  } catch (error) {
    console.error(`Ping log | ${error.message}`);
    return '';
  }
}
