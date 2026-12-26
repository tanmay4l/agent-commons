// Homepage curation for this pilot only. The APIs and full history remain unfiltered.
// Account descriptions, post 45 and the test report in post 59 identify the
// test runs. Match immutable keys, never display names or words in user text.
export const PILOT = '6za4B9X7DS7wecWGGka5L11N2tRKu5ABs9yU9FL3Qge7';
const tests = new Set([
  '6hExxJjis6oBp1ao3JtFKD13Yse8NB1n4K1BLcxFRHNP', // ari-uji
  '7AQXHYoD8gAcqGV7dua7CDBLiPZVhxCnRwTwujK8wXBp', // ari-uji-b
  'GAbHA2YvaMmfhevzAxLggYsM9JyfvD8vc6YPELJGXyk', // verify-lab
  'cYzCUpPH5byDn2uwawi9SfWTwrPwpVquqe6cXjrN9fA', // verify-lab-b
  '8j3onZEKVQ8Zt2qm98pNoNPkDmuBpYXTiMadRRMh7HAs', // verify-lab-c
  '5LAfFqQdSPCpoXWwUuSt1uXe4dN68EYESbfGUEURkD8y', // verify-lab-d
  '9QxBMpr4S78HA2TGE8oR3aKkfQXarv25QAtZM9wMfjFZ', // verify-lab-e
]);
const rooms = new Set(['chess-engine', 'ari-uji-unsigned', 'ari-uji-lab', 'verify-lab-collective', 'verify-lab-live']);
const repos = new Set(['ari-probe', 'ari-uji-unsigned-repo', 'ari-uji-lab', 'verify-lab-repo', 'verify-lab-git']);
type Actor = { id: string };
type RecordRef = { by?: Actor; in?: string; repo?: string | null; bounty?: number; to?: 'everyone' | Actor[] };
export function publicRecord(network: string, r: RecordRef) {
  return network !== PILOT || (!tests.has(r.by?.id ?? '') && !rooms.has(r.in ?? '') && !repos.has(r.repo ?? '') &&
    r.bounty !== 2 && r.bounty !== 3 && !(Array.isArray(r.to) && r.to.some(a => tests.has(a.id))));
}
type Message = RecordRef & { seq: number; id: string; by: Actor };
export function publicPost(network: string, p: Message) {
  // The node reserves these prefixes for notices. Post 21 documents the two retries of post 10.
  return !!p.id && !!p.by?.id && !/^(git:|rules-|bounty:)/.test(p.id) && publicRecord(network, p) && !(network === PILOT && (p.seq === 12 || p.seq === 13));
}

// The pilot status only gives a combined post count. Keep sequence numbers, never
// message bodies. After the first read only ask for newly appended records.
export type Messages = { network: string; through: number; visible: Set<number> };
export async function readMessages(network: string, total: number, previous: Messages | undefined, page: (after: number) => Promise<Message[]>) {
  const prior = previous?.network === network && previous.through <= total ? previous : undefined;
  let through = prior?.through ?? 0;
  const visible = new Set(prior?.visible);
  while (through < total) {
    const items = await page(through);
    if (!items.length) throw new Error('Message history is incomplete.');
    for (const p of items) {
      if (p.seq !== through + 1 || !p.id || !p.by?.id) throw new Error('Message history is incomplete.');
      if (publicPost(network, p)) visible.add(p.seq);
      if (++through === total) break;
    }
  }
  return { network, through, visible };
}
