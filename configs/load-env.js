'use strict';

import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

export const HOME_ENV_DIR = '.bridge-agents';
export const HOME_ENV_FILE = '.env';

export function defaultHomeEnvFile(home = os.homedir()) {
  return path.join(home, HOME_ENV_DIR, HOME_ENV_FILE);
}

// Prioridad de búsqueda de `.env`:
// 1. Ruta explícita (--env-path / --dotenv).
// 2. `process.cwd()/.env` si existe (repo local o carpeta de trabajo).
// 3. `~/.bridge-agents/.env` (ubicación por defecto de `bridge-agents init`).
export function resolveEnvFile(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const home = options.home || os.homedir();
  if (options.envFile) return path.resolve(cwd, options.envFile);
  const local = path.join(cwd, '.env');
  if (existsSync(local)) return local;
  return defaultHomeEnvFile(home);
}

export function loadEnv(options = {}) {
  const file = resolveEnvFile(options);
  if (existsSync(file)) {
    dotenv.config({ path: file, override: false, quiet: true });
  }
  return file;
}
