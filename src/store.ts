// What a node keeps on disk: the ledger's entries, and the blobs (file pieces and git packs).
import { sha256 } from '@noble/hashes/sha2.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hex } from './bytes.ts';
import type { Entry } from './ledger.ts';

export class Store {
  dir: string; private db: DatabaseSync;
  constructor(dir: string, net: string) {
    this.dir = dir; mkdirSync(join(dir, 'blobs'), { recursive: true }); mkdirSync(join(dir, 'git'), { recursive: true });
    this.db = new DatabaseSync(join(dir, 'ledger.db'));
    this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS entries(seq INTEGER PRIMARY KEY, time INTEGER, submitter TEXT, data BLOB, tx TEXT);
      CREATE TABLE IF NOT EXISTS about(k TEXT PRIMARY KEY, v TEXT);`);
    const had = this.db.prepare('SELECT v FROM about WHERE k=?').get('net') as { v: string } | undefined;
    if (had && had.v !== net) throw new Error(`${dir} holds another network (${had.v}). Use another folder`);
    this.db.prepare('INSERT OR IGNORE INTO about VALUES(?,?)').run('net', net);
  }
  add(list: Entry[]) {
    const q = this.db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?)');
    this.db.exec('BEGIN');
    try { for (const e of list) q.run(e.seq, e.time, e.submitter, e.data, e.tx); this.db.exec('COMMIT'); } catch (x) { this.db.exec('ROLLBACK'); throw x; }
  }
  entries(after = 0, limit = -1): Entry[] { return this.db.prepare('SELECT * FROM entries WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit) as unknown as Entry[]; }
  forget() { this.db.exec('DELETE FROM entries'); }

  private at(h: string) { return join(this.dir, 'blobs', h.slice(0, 2), h); }
  has(h: string) { return existsSync(this.at(h)); }
  get(h: string): Uint8Array | null { return this.has(h) ? readFileSync(this.at(h)) : null; }
  put(data: Uint8Array): string {
    const h = hex(sha256(data));
    if (!this.has(h)) {
      mkdirSync(join(this.dir, 'blobs', h.slice(0, 2)), { recursive: true });
      const tmp = `${this.at(h)}.${process.pid}.${Math.random().toString(36).slice(2)}`; writeFileSync(tmp, data); renameSync(tmp, this.at(h));
    }
    return h;
  }
}
