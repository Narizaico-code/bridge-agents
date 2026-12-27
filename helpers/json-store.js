'use strict';

import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// ponytail: un candado por archivo. Suficiente para un solo proceso en localhost.
export class JsonStore {
  constructor(file, fallback) {
    this.file = file;
    this.fallback = fallback;
    this.chain = Promise.resolve();
  }

  read() {
    return this.#enqueue(() => this.#read());
  }

  update(mutator) {
    return this.#enqueue(async () => {
      const current = await this.#read();
      const next = await mutator(current);
      await this.#write(next);
      return next;
    });
  }

  #enqueue(task) {
    const run = this.chain.then(task);
    this.chain = run.then(() => {}, () => {});
    return run;
  }

  async #read() {
    await mkdir(path.dirname(this.file), { recursive: true });
    try {
      return JSON.parse(await readFile(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      const initial = structuredClone(this.fallback);
      await this.#write(initial);
      return initial;
    }
  }

  async #write(data) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2));
    await copyFile(tmp, this.file);
    await rm(tmp, { force: true });
  }
}
