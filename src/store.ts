// What a node keeps on disk: the ledger's entries, and the blobs (file pieces and git packs).
import { sha256 } from '@noble/hashes/sha2.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hex } from './bytes.ts';
import type { Entry } from './ledger.ts';

export class Store {
  dir: string; private db: DatabaseSync; private used = 0;
  private pending: Entry[] = [];
  constructor(dir: string, net: string) {
    this.dir = dir; mkdirSync(join(dir, 'blobs'), { recursive: true }); mkdirSync(join(dir, 'git'), { recursive: true });
    this.db = new DatabaseSync(join(dir, 'ledger.db'));
    this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS entries(seq INTEGER PRIMARY KEY, time INTEGER, submitter TEXT, data BLOB, tx TEXT);
      CREATE TABLE IF NOT EXISTS about(k TEXT PRIMARY KEY, v TEXT);`);
    const had = this.db.prepare('SELECT v FROM about WHERE k=?').get('net') as { v: string } | undefined;
    if (had && had.v !== net) throw new Error(`${dir} holds another network (${had.v}). Use another folder`);
    this.db.prepare('INSERT OR IGNORE INTO about VALUES(?,?)').run('net', net);
    // Only the contiguous prefix is replayable. The node fetches the suffix again from Solana.
    this.db.exec(`DELETE FROM entries WHERE seq >= (
      SELECT min(e.seq) FROM entries e WHERE e.seq > 1
      AND NOT EXISTS (SELECT 1 FROM entries prev WHERE prev.seq = e.seq - 1)
    )`);
    this.recount();
  }
  private recount() {
    this.used = 0;
    for (const f of this.files()) if (/^[0-9a-f]{64}$/.test(f.name)) this.used += f.size;
  }
  /** A small fact this node keeps for itself across restarts, such as what it spent on fees today. It is no part of the network. */
  note(k: string, v: string) { this.db.prepare('INSERT OR REPLACE INTO about VALUES(?,?)').run(`note:${k}`, v); }
  noted(k: string): string | null { return (this.db.prepare('SELECT v FROM about WHERE k=?').get(`note:${k}`) as { v: string } | undefined)?.v ?? null; }
  add(list: Entry[]) {
    for (const entry of list) this.pending.push(entry);
    this.flush();
  }
  flush() {
    if (!this.pending.length) return;
    const q = this.db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?)');
    this.db.exec('BEGIN');
    try {
      for (const e of this.pending) q.run(e.seq, e.time, e.submitter, e.data, e.tx);
      this.db.exec('COMMIT');
      this.pending.length = 0;
    } catch (x) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw x;
    }
  }
  entries(after = 0, limit = -1): Entry[] { return this.db.prepare('SELECT * FROM entries WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit) as unknown as Entry[]; }
  forget() { this.db.exec('DELETE FROM entries'); this.pending.length = 0; }

  private at(h: string) { return join(this.dir, 'blobs', h.slice(0, 2), h); }
  has(h: string) { return existsSync(this.at(h)); }
  get(h: string): Uint8Array | null {
    if (!this.has(h)) return null;
    const data = readFileSync(this.at(h));
    if (hex(sha256(data)) === h) return data;
    unlinkSync(this.at(h));
    this.recount(); // External damage may also have changed the file's length.
    return null;
  }
  put(data: Uint8Array): string {
    const h = hex(sha256(data));
    if (!this.get(h)) {
      mkdirSync(join(this.dir, 'blobs', h.slice(0, 2)), { recursive: true });
      const tmp = `${this.at(h)}.${process.pid}.${Math.random().toString(36).slice(2)}`; writeFileSync(tmp, data); renameSync(tmp, this.at(h)); this.used += data.length;
    }
    return h;
  }
  /** Bytes of blobs on disk. */
  bytes() { return this.used; }
  private *files(): Generator<{ name: string; path: string; size: number; at: number }> {
    for (const d of readdirSync(join(this.dir, 'blobs'))) { const sub = join(this.dir, 'blobs', d); let names: string[]; try { names = readdirSync(sub); } catch { continue; } for (const name of names) { try { const st = statSync(join(sub, name)); if (st.isFile()) yield { name, path: join(sub, name), size: st.size, at: st.mtimeMs }; } catch { /* gone meanwhile */ } } }
  }
  /** Removes uploads that nothing on the network ever named: blobs outside `keep` that are older than `age` ms, and pieces of a write that never finished.
   *  A blob the network names is never removed, whatever its age. Returns how many were removed. */
  sweep(keep: Set<string>, age: number): number {
    let n = 0; const before = Date.now() - age;
    for (const f of this.files()) if (f.at < before && !keep.has(f.name)) { try { unlinkSync(f.path); n++; if (/^[0-9a-f]{64}$/.test(f.name)) this.used -= f.size; } catch { /* gone meanwhile */ } }
    return n;
  }
}
