'use strict';

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveInside, writeIncludedAttachments } from '../helpers/safe-path.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bridge-safe-'));
  const repo = path.join(root, 'repo');
  const outside = path.join(root, 'outside');
  await mkdir(repo, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, 'secreto.txt'), 'no debe tocarse');
  return {
    repo,
    outside,
    async drop() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('escribe adjuntos legítimos dentro del repo', async () => {
  const fx = await fixture();
  try {
    const written = await writeIncludedAttachments(fx.repo, [
      { path: 'docs/nuevo/brief.md', content: '# ok', included: true },
      { path: 'docs/omitido.md', content: 'no', included: false },
    ]);
    assert.equal(written.length, 1);
    assert.equal(existsSync(path.join(fx.repo, 'docs', 'nuevo', 'brief.md')), true);
    assert.equal(existsSync(path.join(fx.repo, 'docs', 'omitido.md')), false);
  } finally {
    await fx.drop();
  }
});

test('bloquea traversal léxico y rutas absolutas', async () => {
  const fx = await fixture();
  try {
    assert.throws(() => resolveInside(fx.repo, '../outside/secreto.txt'), /sale del repositorio/);
    assert.throws(() => resolveInside(fx.repo, path.join(fx.outside, 'secreto.txt')), /relativa/);
    await assert.rejects(writeIncludedAttachments(fx.repo, [
      { path: '../outside/secreto.txt', content: 'x', included: true },
    ]), /sale del repositorio/);
  } finally {
    await fx.drop();
  }
});

test('bloquea un enlace de directorio (junction o symlink) que apunta fuera', async () => {
  const fx = await fixture();
  try {
    const link = path.join(fx.repo, 'acceso-directo');
    await symlink(fx.outside, link, process.platform === 'win32' ? 'junction' : 'dir');

    assert.throws(
      () => resolveInside(fx.repo, 'acceso-directo/secreto.txt'),
      /escapa del repositorio por un enlace/,
    );
    await assert.rejects(
      writeIncludedAttachments(fx.repo, [
        { path: 'acceso-directo/sub/carpeta/escape.txt', content: 'x', included: true },
      ]),
      /escapa del repositorio por un enlace/,
    );
    assert.equal(existsSync(path.join(fx.outside, 'sub')), false);
    assert.equal(existsSync(path.join(fx.outside, 'escape.txt')), false);
  } finally {
    await fx.drop();
  }
});
