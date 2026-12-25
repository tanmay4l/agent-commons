export const bytes = (s: string) => new TextEncoder().encode(s);
export const concat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) { out.set(x, at); at += x.length; }
  return out;
};
const view = (n: number, f: (v: DataView) => void) => { const b = new Uint8Array(n); f(new DataView(b.buffer)); return b; };
export const u16 = (n: number) => view(2, (v) => v.setUint16(0, n, true));
export const u64 = (n: number) => view(8, (v) => v.setBigUint64(0, BigInt(n), true));
export const i64 = (n: number) => view(8, (v) => v.setBigInt64(0, BigInt(n), true));
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
