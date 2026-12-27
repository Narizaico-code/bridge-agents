// Rota data/server.log y data/server.err.log si pasan de 2 MB y deja la línea
// de arranque con timestamp. Lo invoca scripts/start-hidden.ps1 antes de lanzar
// node, para no duplicar la lógica de rotación en PowerShell.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendStartupLine, rotateLogFile } from '../src/log-rotation.js';

const aquí = path.dirname(fileURLToPath(import.meta.url));
const root = process.argv[2] ? path.resolve(process.argv[2]) : path.dirname(aquí);
const dataDir = path.join(root, 'data');
const port = Number(process.argv[3]) || 4310;

const resultado = {};
for (const nombre of ['server.log', 'server.err.log']) {
  resultado[nombre] = await rotateLogFile({ file: path.join(dataDir, nombre) });
}
resultado.arranque = (await appendStartupLine(path.join(dataDir, 'server.log'), { port })).trim();

console.log(JSON.stringify(resultado));
