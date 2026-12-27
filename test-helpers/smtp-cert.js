'use strict';

// Certificado autofirmado efímero para el mock SMTP de los tests.
// Usa solo node:crypto (sin openssl ni binarios externos) para funcionar
// igual en Windows y Linux, y evitar claves privadas .pem rastreadas en git.
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag, ...parts) {
  const content = Buffer.concat(parts.map((part) => (Buffer.isBuffer(part) ? part : Buffer.from(part))));
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

const seq = (...parts) => der(0x30, ...parts);
const setOf = (...parts) => der(0x31, ...parts);
const oid = (bytes) => der(0x06, Buffer.from(bytes));
const utf8 = (text) => der(0x0c, Buffer.from(text, 'utf8'));
const utcTime = (date) => {
  const iso = date.toISOString();
  const text = `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`
    + `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return der(0x17, Buffer.from(text, 'ascii'));
};

function integer(bytes) {
  let value = Buffer.from(bytes);
  while (value.length > 1 && value[0] === 0) value = value.subarray(1);
  if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]);
  return der(0x02, value);
}

// OIDs: sha256WithRSAEncryption 1.2.840.113549.1.1.11 y CN 2.5.4.3.
const SHA256_WITH_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b];
const COMMON_NAME = [0x55, 0x04, 0x03];
const DER_NULL = Buffer.from([0x05, 0x00]);

function pem(label, derBytes) {
  const body = derBytes.toString('base64').replace(/.{1,64}/g, '$&\n');
  return `-----BEGIN ${label}-----\n${body}-----END ${label}-----\n`;
}

export function createSelfSignedCert({ commonName = 'localhost', days = 365 } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serialBytes = randomBytes(16);
  serialBytes[0] = (serialBytes[0] & 0x7f) | 0x01;

  const algorithm = seq(oid(SHA256_WITH_RSA), DER_NULL);
  const name = seq(setOf(seq(oid(COMMON_NAME), utf8(commonName))));
  const now = Date.now();
  const validity = seq(
    utcTime(new Date(now - 24 * 60 * 60 * 1000)),
    utcTime(new Date(now + days * 24 * 60 * 60 * 1000)),
  );
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const tbs = seq(
    der(0xa0, integer(Buffer.from([2]))), // v3
    integer(serialBytes),
    algorithm,
    name,
    validity,
    name,
    spki,
  );
  const signature = sign('sha256', tbs, privateKey);
  const certificate = seq(tbs, algorithm, der(0x03, Buffer.from([0x00]), signature));

  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: pem('CERTIFICATE', certificate),
  };
}
