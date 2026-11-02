// Shared contract for all scripts: exit codes and the single-JSON-object stdout.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const EXIT = Object.freeze({ PASSED: 0, FAILED: 1, NOT_VERIFIED: 2, USAGE: 3 });

// Prints `obj` as one JSON object on stdout, then exits with `exitCode`.
export function emit(obj, exitCode) {
  process.stdout.write(JSON.stringify(obj) + '\n', () => process.exit(exitCode));
  // Never returns: the write callback exits once stdout has flushed.
  return new Promise(() => {});
}

// True when `importMetaUrl` is the script node was started with. argv[1] keeps symlinks and
// import.meta.url resolves them: comparing them raw skips main on a symlinked install, and a judge
// then exits 0 with no output, which reads as a pass.
export function isMain(importMetaUrl) {
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === importMetaUrl;
  } catch {
    return false; // Imported from a REPL, stdin or -e, where argv[1] is not a file.
  }
}
