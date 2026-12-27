// Trusted adapter in the offline job. Never evaluate a submission with Node.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
const { getQuickJS, shouldInterruptAfterDeadline } = await import(process.argv[1]);
const engine = await getQuickJS(), code = readFileSync('tideline.js', 'utf8');
console.log('ready');
for await (const line of createInterface({ input: process.stdin })) {
  const vm = engine.newContext();
  try {
    vm.runtime.setMemoryLimit(4 * 1024 * 1024);
    vm.runtime.setMaxStackSize(128 * 1024);
    vm.evalCode('delete globalThis.Date; delete Math.random; let reply = ""; const stdout = s => { reply += s }; const stdin = ' + JSON.stringify(line)).unwrap().dispose();
    // The clock starts with the submitted code. What this file does before it is not the player's time.
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 50));
    const result = vm.evalCode(code);
    if (result.error) { result.error.dispose(); console.log('-'); continue; }
    result.value.dispose();
    const answer = vm.evalCode('typeof reply === "string" && reply.length === 3 ? reply : "-"');
    if (answer.error) { answer.error.dispose(); console.log('-'); continue; }
    const move = vm.getString(answer.value);
    answer.value.dispose();
    console.log(/^[NESWH]{3}$/.test(move) ? move : '-');
  } finally { vm.dispose(); }
}
