// Fail closed on old binaries too. A build label prevents accidents, it cannot authenticate a binary.
export function standardClock(bytes: Buffer) {
  if (!bytes.includes('commons-bounty standard clock 60/604800/2592000') || bytes.includes('commons-bounty TEST BUILD')) {
    throw new Error('Refusing a short or unrecognized bounty clock. Rebuild with npm run build:bounty:v3.');
  }
}
