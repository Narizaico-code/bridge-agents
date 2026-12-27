// Genera el ícono pixelado 16x16 de la Aduana (negro/azul/morado/verde/amarillo)
// en public/icon-192.png, public/icon-512.png y public/favicon.ico.
// Uso: node scripts/gen-icons.mjs   (sin dependencias externas)
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public');

const PALETTE = {
  K: [0x00, 0x00, 0x00, 0xff], // negro
  B: [0x00, 0x44, 0xff, 0xff], // azul
  P: [0x6e, 0x00, 0xff, 0xff], // morado
  G: [0x00, 0xc8, 0x53, 0xff], // verde
  Y: [0xff, 0xe6, 0x00, 0xff], // amarillo
  '.': [0x00, 0x00, 0x00, 0x00], // transparente
};

// 16x16: marco negro, haz amarillo, pilar azul, pilar morado y compuerta verde.
const GRID = [
  'KKKKKKKKKKKKKKKK',
  'KKKKKKKKKKKKKKKK',
  'KKKKYYYYYYKKKKKK',
  'KKKKYYYYYYKKKKKK',
  'KKKKKKKKKKKKKKKK',
  'KBBKKKKKKKKKKPPK',
  'KBBKKKKKKKKKKPPK',
  'KBBKKKKKKKKKKPPK',
  'KBBKKKKKKKKKKPPK',
  'KBBKKKKGGKKKKPPK',
  'KBBKKKGGGGKKKPPK',
  'KBBKKGGGGGGKKPPK',
  'KBBKGGGGGGGGKPPK',
  'KBBKKKKGGKKKKPPK',
  'KBBKKKKKKKKKKPPK',
  'KKKKKKKKKKKKKKKK',
];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function pixels(size) {
  const scale = size / GRID.length;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = GRID[Math.floor(y / scale)];
    const offset = y * (size * 4 + 1);
    raw[offset] = 0; // filtro None
    for (let x = 0; x < size; x += 1) {
      const color = PALETTE[row[Math.floor(x / scale)]] || PALETTE['.'];
      const at = offset + 1 + x * 4;
      raw[at] = color[0];
      raw[at + 1] = color[1];
      raw[at + 2] = color[2];
      raw[at + 3] = color[3];
    }
  }
  return raw;
}

function png(size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // profundidad de bits
  header[9] = 6; // RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels(size), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function ico(sizes) {
  const images = sizes.map((size) => ({ size, data: png(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = header.length + images.length * 16;
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size === 256 ? 0 : image.size;
    entry[1] = image.size === 256 ? 0 : image.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += image.data.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'icon-192.png'), png(192));
writeFileSync(path.join(outDir, 'icon-512.png'), png(512));
writeFileSync(path.join(outDir, 'favicon.ico'), ico([16, 32, 48]));
console.log('Íconos generados en public/: icon-192.png, icon-512.png, favicon.ico');
