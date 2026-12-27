// Writes src/letters.ts: which characters are letters, marks and numbers, fixed at one version of Unicode.
// Run it only for a new version of the network's rules: a changed table accepts other names. node scripts/letters.ts
import { writeFileSync } from 'node:fs';
const ranges = (what: RegExp) => {
  let out = '', from = -1; const p = (n: number) => `\\u{${n.toString(16)}}`;
  for (let c = 0; c <= 0x110000; c++) { const is = c < 0x110000 && (c < 0xd800 || c > 0xdfff) && what.test(String.fromCodePoint(c)); if (is && from < 0) from = c; if (!is && from >= 0) { out += from === c - 1 ? p(from) : `${p(from)}-${p(c - 1)}`; from = -1; } }
  return out;
};
const table = (name: string, what: RegExp) => `export const ${name} = String.raw\`${ranges(what)}\`;\n`;
writeFileSync(new URL('../src/letters.ts', import.meta.url), `// Written by scripts/letters.ts from Unicode ${process.versions.unicode}. Never edit it, and never write it anew for a version of the rules that is in use.
// Every node has to accept the same names. The tables inside Node change with its version, so the rules carry their own.
${table('LETTER', /\p{L}/u)}${table('MARK', /\p{M}/u)}${table('NUMBER', /\p{N}/u)}`);
