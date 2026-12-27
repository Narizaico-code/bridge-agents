'use strict';

import { executeCmd } from './cmd-run.js';
import { writeCmdResultFile } from './bridge-results.js';

// P3-06 · `cmd.run` se extrajo del dispatcher para dejar sitio al auto-revivir
// sin pasar de 450 líneas. La lógica es la misma que vivía en dispatchCmdRun.
// P3-08 · cmd.timeoutMs y RES-<id>.json con status completed/failed en Drive.
// P3-11: un cmd.run con lote también cuenta para la barrera aunque lo haya
// pedido una sesión local; antes solo NEON-ORQ disparaba el ping.
function shouldNotifyNeon(message) {
  return message?.from === 'NEON-ORQ' || Boolean(String(message?.batchId || '').trim());
}

function failedResult(message, reason) {
  return {
    cwd: String(message?.cmd?.cwd || ''),
    command: String(message?.cmd?.command || ''),
    exitCode: -1,
    timedOut: false,
    status: 'failed',
    durationMs: 0,
    stdout: '',
    stderr: String(reason || 'cmd.run inválido'),
  };
}

export function createCmdDispatch({ bridge = {}, deliverToNeon, runCmdExec } = {}) {
  async function writeResultFile(plan, message, result) {
    if (!bridge.driveDir) return;
    try {
      plan.resultFile = await writeCmdResultFile({
        driveDir: bridge.driveDir,
        message,
        result,
      });
    } catch (err) {
      plan.resultFileError = err.message;
    }
  }

  return async function dispatchCmdRun(message) {
    const base = {
      channel: 'powershell',
      backend: 'powershell',
      delivered: false,
      target: message.to || 'ADUANA',
      kind: 'cmd.run',
      error: '',
    };
    let result;
    try {
      result = await executeCmd(message.cmd, {
        timeoutMs: message.cmd?.timeoutMs ?? bridge.cmdTimeoutMs,
        max: bridge.cmdResultMax,
        run: runCmdExec,
      });
    } catch (err) {
      const plan = { ...base, error: err.message, reason: err.message, cmd: null };
      if (shouldNotifyNeon(message)) await writeResultFile(plan, message, failedResult(message, err.message));
      return plan;
    }
    const delivered = result.exitCode === 0 && !result.timedOut;
    const reason = delivered
      ? 'Comando ejecutado en PowerShell'
      : result.timedOut
        ? 'Comando detenido por timeout'
        : `Comando terminó con código ${result.exitCode}`;
    const plan = { ...base, delivered, reason, cmd: result, result };

    // Gemini Neon espera la salida en bridge/<project>/inbox/RES-<id>.json.
    // Con lote, la barrera también escucha cmd.run de sesiones locales.
    if (shouldNotifyNeon(message) && typeof deliverToNeon === 'function') {
      if (bridge.driveDir) await writeResultFile(plan, message, result);
      const prefix = message.project ? `${message.project}/` : '';
      const summary = result.stdout || result.stderr || 'sin salida';
      const resultId = `RES-${message.id}`;
      const delivery = await deliverToNeon({
        message,
        project: message.project,
        id: resultId,
        status: delivered ? 'completed' : 'failed',
        exitCode: result.exitCode,
        subject: `${prefix}${resultId}`,
        text: `CMD ${message.id} · exit ${result.exitCode} · ${summary}`,
      });
      plan.ping = delivery.ping;
      if (delivery.batch) plan.batch = delivery.batch;
    }
    return plan;
  };
}
