// Asks a yes/no question on the controlling terminal, not on stdin (stdin may be a script, as under `curl | bash`).
import fs from 'node:fs';

export const DEFAULT_TTY = '/dev/tty';

export class NoTtyError extends Error {
  constructor(message = 'there is no terminal to ask on') {
    super(message);
    this.name = 'NoTtyError';
  }
}

/**
 * The files to read the answer from and write the question to, and the flags to open the second with. Windows has
 * no /dev/tty: the console devices \\.\CONIN$ and \\.\CONOUT$ (a bare "CONIN$" is an ordinary file name to Node),
 * and the console output must be opened read-write; opened for append, a write to it fails.
 */
export function ttyPaths(ttyPath = DEFAULT_TTY, platform = process.platform) {
  if (platform === 'win32' && ttyPath === DEFAULT_TTY) return { input: '\\\\.\\CONIN$', output: '\\\\.\\CONOUT$', outFlags: 'r+' };
  return { input: ttyPath, output: ttyPath, outFlags: 'a' };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** One line from `fd`, without its line ending; '' at end of input. */
function readLine(fd) {
  const chunk = Buffer.alloc(1);
  const bytes = [];
  for (let spins = 0; bytes.length < 1024; ) {
    let n;
    try {
      n = fs.readSync(fd, chunk, 0, 1, null);
    } catch (e) {
      if (e.code === 'EAGAIN' && spins++ < 6000) {
        sleep(10);
        continue;
      }
      if (e.code === 'EOF') break;
      throw e;
    }
    if (n === 0 || chunk[0] === 0x0a) break;
    bytes.push(chunk[0]);
  }
  return Buffer.from(bytes).toString('utf8').replace(/\r$/, '');
}

/**
 * Ask `question` and read one line: "y" or "yes" in any case is true, anything else false. `yes` answers true
 * without asking. Throws NoTtyError when the terminal cannot be opened.
 */
export async function confirm(question, { yes = false, ttyPath = DEFAULT_TTY } = {}) {
  if (yes) return true;
  const { input, output, outFlags } = ttyPaths(ttyPath);
  let inFd;
  let outFd;
  try {
    inFd = fs.openSync(input, 'r');
    outFd = fs.openSync(output, outFlags);
  } catch (e) {
    if (inFd !== undefined) fs.closeSync(inFd);
    throw new NoTtyError(`there is no terminal to ask on (${e.code || e.message})`);
  }
  try {
    fs.writeSync(outFd, `${question} `);
    return /^(y|yes)$/i.test(readLine(inFd).trim());
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
}
