'use strict';

import { format } from 'node:util';

// P3-10: los crashes del proceso tienen que quedar en stderr con fecha ISO y
// stack completo, porque start-hidden.ps1 redirige stderr a data/server.err.log.
// Sin esto, un uncaughtException mata la aduana y no deja rastro en el log.

export const CRASH_TYPES = ['uncaughtException', 'unhandledRejection'];

function toIsoDate(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

// Normaliza cualquier razón (Error, string, objeto suelto) a un Error legible.
export function toError(reason) {
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string') return new Error(reason);
  return new Error(format('%o', reason));
}

export function formatCrash(reason, { type = 'uncaughtException', at = new Date() } = {}) {
  const error = toError(reason);
  const stack = error.stack || `${error.name}: ${error.message}`;
  return `[${toIsoDate(at)}] ${type}: ${stack}\n`;
}

// `target` se inyecta en los tests para no tocar el proceso real.
export function installProcessLogger({
  target = process,
  now = () => new Date(),
  write,
  exitOnUncaught = true,
  exitCode = 1,
} = {}) {
  const emit = write || ((line) => {
    try {
      target.stderr.write(line);
    } catch {
      // si stderr ya no existe no hay nada más que hacer
    }
  });

  const handlers = {
    uncaughtException: (error) => {
      emit(formatCrash(error, { type: 'uncaughtException', at: now() }));
      // Sin handler Node sale con código 1; al registrar uno hay que forzarlo.
      if (exitOnUncaught) target.exit?.(exitCode);
    },
    unhandledRejection: (reason) => {
      emit(formatCrash(reason, { type: 'unhandledRejection', at: now() }));
    },
  };

  target.on('uncaughtException', handlers.uncaughtException);
  target.on('unhandledRejection', handlers.unhandledRejection);

  return {
    handlers,
    uninstall() {
      target.removeListener?.('uncaughtException', handlers.uncaughtException);
      target.removeListener?.('unhandledRejection', handlers.unhandledRejection);
    },
  };
}
