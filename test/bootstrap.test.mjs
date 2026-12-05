// Tests for bootstrap/bootstrap.sh. Each test sources the script with WB_BOOTSTRAP_LIB=1 and calls one function,
// with HOME set to a temp folder and PATH set to a folder of stubs plus a folder of the few system tools it needs.
// No real claude, fnm, nvm, brew, curl or git is ever run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'bootstrap', 'bootstrap.sh');
const skip = process.platform === 'win32' ? 'bash starter is for Linux, WSL and macOS' : false;
const SYS_TOOLS = ['bash', 'cat', 'mkdir', 'rm', 'mktemp', 'grep', 'sed', 'uname', 'basename', 'dirname', 'chmod', 'env'];
const bashPath = skip ? '' : execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const worlds = [];
after(() => { for (const d of worlds) rmSync(d, { recursive: true, force: true }); });

/** A temp world: home, a stub folder, a folder of real system tools, a log every stub appends to. */
function world() {
  const base = mkdtempSync(join(tmpdir(), 'wb-bootstrap-'));
  worlds.push(base);
  const w = { base, home: join(base, 'home'), stubs: join(base, 'stubs'), sys: join(base, 'sys'), tmp: join(base, 'tmp'), log: join(base, 'stub.log') };
  for (const d of [w.home, w.stubs, w.sys, w.tmp]) mkdirSync(d, { recursive: true });
  writeFileSync(w.log, '');
  for (const t of SYS_TOOLS) {
    const p = execFileSync(bashPath, ['-c', `command -v ${t}`], { encoding: 'utf8' }).trim();
    symlinkSync(p, join(w.sys, t));
  }
  return w;
}

/** A stub executable: logs "<name> <args>" and then runs `body` (bash). */
function stub(w, name, body = '') {
  const p = join(w.stubs, name);
  writeFileSync(p, `#!${bashPath}\nprintf '%s %s\\n' "${name}" "$*" >> "$WB_STUB_LOG"\n${body}\n`);
  chmodSync(p, 0o755);
}

const CLAUDE_OK = `case "$1 $2" in
  "--version "*) echo "2.1.334 (Claude Code)";;
  "auth status") exit 0;;
esac`;
const FNM_22 = `[ "$1" = exec ] && [ "$3" = node ] && [ "$4" = --version ] && echo v22.11.0
exit 0`;
// git clone ... <dir>: make the folder with a profile.json; anything else succeeds silently.
const GIT_OK = `if [ "$1" = clone ]; then for a; do d=$a; done; mkdir -p "$d/.git"; : > "$d/profile.json"; fi`;

/** Every tool the starter might reach, stubbed. */
function allStubs(w, over = {}) {
  const bodies = { claude: CLAUDE_OK, fnm: FNM_22, git: GIT_OK, curl: '', brew: '', node: '', ...over };
  for (const [n, b] of Object.entries(bodies)) if (b !== null) stub(w, n, b);
}

function run(w, code, env = {}) {
  const r = spawnSync(bashPath, ['-c', `WB_BOOTSTRAP_LIB=1 . "$WB_SCRIPT"; ${code}`], {
    encoding: 'utf8',
    env: { HOME: w.home, PATH: `${w.stubs}:${w.sys}`, TMPDIR: w.tmp, WB_STUB_LOG: w.log, WB_SCRIPT: script, SHELL: '/bin/bash', ...env },
  });
  return { ...r, log: readFileSync(w.log, 'utf8') };
}

test('find_node_manager: fnm wins over nvm, then nvm, then none', { skip }, () => {
  const w = world();
  const nvmDir = join(w.home, '.nvm');
  mkdirSync(nvmDir);
  writeFileSync(join(nvmDir, 'nvm.sh'), 'nvm() { :; }\n');
  stub(w, 'fnm');
  assert.equal(run(w, 'find_node_manager', { NVM_DIR: nvmDir }).stdout.trim(), 'fnm');

  const w2 = world();
  mkdirSync(join(w2.home, '.nvm'));
  writeFileSync(join(w2.home, '.nvm', 'nvm.sh'), 'nvm() { :; }\n');
  assert.equal(run(w2, 'find_node_manager', { NVM_DIR: join(w2.home, '.nvm') }).stdout.trim(), 'nvm');

  const w3 = world();
  const r3 = run(w3, 'find_node_manager');
  assert.equal(r3.stdout.trim(), 'none');
  assert.match(r3.stderr, /^==> /m);
});

test('find_node_manager: finds fnm in its install folder when it is not on PATH', { skip }, () => {
  const w = world();
  const dir = join(w.home, '.local', 'share', 'fnm');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'fnm'), `#!${bashPath}\n`);
  chmodSync(join(dir, 'fnm'), 0o755);
  assert.equal(run(w, 'find_node_manager').stdout.trim(), 'fnm');
});

test('node_default_major parses the default Node major from fnm and from nvm', { skip }, () => {
  const w = world();
  stub(w, 'fnm', FNM_22);
  const r = run(w, 'node_default_major');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '22');
  assert.match(r.log, /^fnm exec --using=default node --version$/m);

  const w2 = world();
  const nvmDir = join(w2.home, '.nvm');
  mkdirSync(nvmDir);
  writeFileSync(join(nvmDir, 'nvm.sh'), 'nvm() { printf "nvm %s\\n" "$*" >> "$WB_STUB_LOG"; echo v20.18.1; }\n');
  const r2 = run(w2, 'node_default_major', { NVM_DIR: nvmDir });
  assert.equal(r2.stdout.trim(), '20');
  assert.match(r2.log, /^nvm exec --silent default node --version$/m);
});

test('main with no terminal and no --yes exits 3 before running anything', { skip }, () => {
  const w = world();
  allStubs(w);
  const r = run(w, 'main', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.log, '');
  assert.match(r.stderr, /--yes/);
});

test('main --dry-run with no terminal plans without changing anything and cleans its temp folder', { skip }, () => {
  const w = world();
  allStubs(w);
  const r = run(w, 'main --dry-run', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.log, /^claude (update|auth login)/m);
  assert.doesNotMatch(r.log, /^(curl|brew|node) /m);
  assert.doesNotMatch(r.log, /^fnm (install|default)/m);
  assert.match(r.log, /^git clone --depth 1 --branch main https:\/\/github\.com\/AbdoTaha15\/claude-code-workbench\.git /m);
  assert.match(r.log, /^fnm exec --using=default node \S+\/plugins\/workbench\/bin\/workbench-profile apply --profile \S+\/plugins\/workbench\/profiles\/default\.json --node-manager-found fnm --node-default 22 --dry-run$/m);
  assert.deepEqual(readdirSync(w.tmp), []);
  assert.equal(existsSync(join(w.home, '.claude')), false);
  assert.deepEqual(readdirSync(w.home), []);
});

test('main --dry-run with Claude Code missing reports what it would install and stops with 0', { skip }, () => {
  const w = world();
  allStubs(w, { claude: null });
  const r = run(w, 'main --dry-run', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /would install Claude Code/i);
  assert.doesNotMatch(r.log, /^(curl|claude|brew) /m);
  assert.doesNotMatch(r.log, /workbench-profile/);
  assert.deepEqual(readdirSync(w.tmp), []);
});

test('main --yes installs nothing new when all is present, updates Claude Code and hands over', { skip }, () => {
  const w = world();
  allStubs(w);
  const r = run(w, 'main --yes', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^claude update$/m);
  assert.match(r.log, /^claude auth status$/m);
  assert.ok(existsSync(join(w.home, '.claude', 'workbench', 'bootstrap', 'workbench', '.git')));
  assert.match(r.log, /^fnm exec --using=default node \S+\/\.claude\/workbench\/bootstrap\/workbench\/plugins\/workbench\/bin\/workbench-profile apply --profile \S+ --node-manager-found fnm --node-default 22 --yes$/m);
  for (const line of r.stderr.trim().split('\n')) assert.match(line, /^==> /);
});

test('main hands over with fnm\'s folder on PATH when fnm is not on PATH (the plan runs `fnm` by name)', { skip }, () => {
  const w = world();
  allStubs(w, { fnm: null });
  const dir = join(w.home, '.local', 'share', 'fnm');
  mkdirSync(dir, { recursive: true });
  const fnm = join(dir, 'fnm');
  writeFileSync(fnm, `#!${bashPath}\nprintf 'fnm %s\\n' "$*" >> "$WB_STUB_LOG"\ncase "$4" in *workbench-profile) printf 'PATH=%s\\n' "$PATH" >> "$WB_STUB_LOG";; esac\n${FNM_22}\n`);
  chmodSync(fnm, 0o755);
  const r = run(w, 'main --yes', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^fnm exec --using=default node \S+workbench-profile apply /m);
  const handed = r.log.split('\n').find((l) => l.startsWith('PATH='));
  assert.ok(handed, r.log);
  assert.deepEqual(handed.slice(5).split(':').filter((d) => d === dir), [dir]);
});

test('main stops with 1 when Claude Code is older than 2.1.334', { skip }, () => {
  const w = world();
  allStubs(w, { claude: `[ "$1" = --version ] && echo "2.1.99 (Claude Code)"; exit 0` });
  const r = run(w, 'main --yes', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /2\.1\.334/);
  assert.doesNotMatch(r.log, /workbench-profile/);
});

test('fetch_repo refuses ssh:// and scp-style URLs without running git', { skip }, () => {
  const w = world();
  allStubs(w);
  for (const url of ['ssh://git@example.com/o/r.git', 'git@example.com:o/r.git', 'user@host:path/r.git']) {
    const r = run(w, `fetch_repo '${url}' "$HOME/x" main`);
    assert.notEqual(r.status, 0, url);
    assert.match(r.stderr, /https/);
  }
  assert.equal(readFileSync(w.log, 'utf8'), '');
});

test('fetch_repo clones over https with SSH disabled, then updates in place', { skip }, () => {
  const w = world();
  allStubs(w, { git: `${GIT_OK}\necho "GIT_SSH_COMMAND=$GIT_SSH_COMMAND GIT_TERMINAL_PROMPT=$GIT_TERMINAL_PROMPT" >> "$WB_STUB_LOG"` });
  const r = run(w, `fetch_repo https://example.com/o/r.git "$HOME/r" v1 && fetch_repo https://example.com/o/r.git "$HOME/r" v1`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^git clone --depth 1 --branch v1 https:\/\/example\.com\/o\/r\.git \S+\/r$/m);
  assert.match(r.log, /^GIT_SSH_COMMAND=false GIT_TERMINAL_PROMPT=1$/m);
  assert.match(r.log, /^git -C \S+\/r fetch --depth 1 origin v1$/m);
  assert.match(r.log, /^git -C \S+\/r reset --hard FETCH_HEAD$/m);
});

test('ensure_signed_in skips when claude auth status succeeds or ANTHROPIC_API_KEY is set', { skip }, () => {
  const w = world();
  allStubs(w);
  const r = run(w, 'ensure_signed_in', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.log, 'claude auth status\n');

  const w2 = world();
  allStubs(w2, { claude: 'exit 1' });
  const r2 = run(w2, 'ensure_signed_in', { WB_TTY: '/nonexistent', ANTHROPIC_API_KEY: 'test-key' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.log, '');
  assert.doesNotMatch(r2.stdout + r2.stderr, /test-key/);

  const w3 = world();
  allStubs(w3, { claude: 'exit 1' });
  const r3 = run(w3, 'ensure_signed_in', { WB_TTY: '/nonexistent' });
  assert.equal(r3.status, 3);
  assert.match(r3.stderr, /claude auth login/);
  assert.doesNotMatch(r3.log, /auth login/);
});

test('--profile: ssh sources are refused, missing paths and bad flags are usage errors', { skip }, () => {
  const w = world();
  allStubs(w);
  const cases = [
    "main --dry-run --profile ssh://git@example.com/o/p.git",
    "main --dry-run --profile git@example.com:o/p.git",
    "main --dry-run --profile \"$HOME/missing\"",
    "main --dry-run --profile",
    "main --dry-run --node-manager volta",
    "main --dry-run --bogus",
  ];
  for (const c of cases) {
    const r = run(w, c, { WB_TTY: '/nonexistent' });
    assert.equal(r.status, 2, `${c}: ${r.stderr}`);
    assert.equal(r.stderr.trim().split('\n').length, 1, c);
  }
  assert.equal(readFileSync(w.log, 'utf8'), '');
});

test('--profile: a local folder and a local .json file are passed through', { skip }, () => {
  const w = world();
  allStubs(w);
  const dir = join(w.base, 'prof');
  mkdirSync(dir);
  writeFileSync(join(dir, 'profile.json'), '{}');
  const r = run(w, `main --dry-run --profile "${dir}"`, { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, new RegExp(`apply --profile ${dir}/profile\\.json `));
  const r2 = run(w, `main --dry-run --profile "${dir}/profile.json"`, { WB_TTY: '/nonexistent' });
  assert.match(r2.log, new RegExp(`apply --profile ${dir}/profile\\.json `));
  const r3 = run(w, `main --dry-run --profile https://example.com/o/p.git#v2`, { WB_TTY: '/nonexistent' });
  assert.equal(r3.status, 0, r3.stderr);
  assert.match(r3.log, /^git clone --depth 1 --branch v2 https:\/\/example\.com\/o\/p\.git \S+$/m);
  assert.match(r3.log, /apply --profile \S+\/profile\/profile\.json /);
  const r4 = run(w, `main --dry-run --profile https://example.com/o/q.git`, { WB_TTY: '/nonexistent' });
  assert.equal(r4.status, 0, r4.stderr);
  assert.match(r4.log, /^git clone --depth 1 https:\/\/example\.com\/o\/q\.git \S+$/m);
});

test('ensure_node installs the LTS with --yes when the default Node is too old', { skip }, () => {
  const w = world();
  allStubs(w, { fnm: `[ "$1" = exec ] && { [ -f "$HOME/lts" ] && echo v22.11.0 || echo v18.20.0; }
[ "$1" = default ] && : > "$HOME/lts"
exit 0` });
  const r = run(w, 'WB_YES=1; WB_NM=fnm; ensure_node');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^fnm install --lts$/m);
  assert.match(r.log, /^fnm default lts-latest$/m);
});

test('add_fnm_shell_line adds the fnm lines once to the bash startup file', { skip }, () => {
  const w = world();
  const r = run(w, 'WB_OS=linux; add_fnm_shell_line; add_fnm_shell_line');
  assert.equal(r.status, 0, r.stderr);
  const rc = readFileSync(join(w.home, '.bashrc'), 'utf8');
  assert.equal(rc.match(/fnm env --use-on-cd --shell bash/g).length, 1);
  assert.match(rc, /^export PATH="\$HOME\/\.local\/share\/fnm:\$PATH"$/m);
});

// A curl stub whose "download" is an installer that logs the arguments bash -s -- passes it.
const CURL_INSTALLER = `printf '%s\\n' 'printf "installer %s\\\\n" "$*" >> "$WB_STUB_LOG"'`;

test('install_fnm on macOS without Homebrew runs the fnm script with --force-install', { skip }, () => {
  const w = world();
  stub(w, 'uname', 'echo Darwin');
  stub(w, 'curl', CURL_INSTALLER);
  const r = run(w, 'WB_OS=$(detect_os); install_fnm');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^curl -fsSL https:\/\/fnm\.vercel\.app\/install$/m);
  assert.match(r.log, /^installer --install-dir \S+\/home\/\.local\/share\/fnm --skip-shell --force-install$/m);
  assert.doesNotMatch(r.log, /^brew /m);
  assert.match(readFileSync(join(w.home, '.bash_profile'), 'utf8'), /^export PATH="\$HOME\/\.local\/share\/fnm:\$PATH"$/m);
});

test('install_fnm on macOS with Homebrew uses brew and adds no PATH line', { skip }, () => {
  const w = world();
  stub(w, 'uname', 'echo Darwin');
  stub(w, 'curl', CURL_INSTALLER);
  stub(w, 'brew');
  const r = run(w, 'WB_OS=$(detect_os); install_fnm');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^brew install fnm$/m);
  assert.doesNotMatch(r.log, /^(curl|installer) /m);
  const rc = readFileSync(join(w.home, '.bash_profile'), 'utf8');
  assert.doesNotMatch(rc, /export PATH/);
  assert.match(rc, /fnm env --use-on-cd --shell bash/);
});

test('install_fnm on Linux runs the fnm script without --force-install', { skip }, () => {
  const w = world();
  stub(w, 'uname', 'echo Linux');
  stub(w, 'curl', CURL_INSTALLER);
  stub(w, 'brew');
  const r = run(w, 'WB_OS=$(detect_os); install_fnm');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^installer --install-dir \S+\/home\/\.local\/share\/fnm --skip-shell$/m);
  assert.doesNotMatch(r.log, /^brew /m);
  assert.match(readFileSync(join(w.home, '.bashrc'), 'utf8'), /fnm env --use-on-cd --shell bash/);
});

test('main stops before anything runs when fnm would be installed and unzip is missing', { skip }, () => {
  const w = world();
  allStubs(w, { fnm: null });
  const r = run(w, 'main --yes', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unzip/);
  assert.match(r.stderr, /sudo apt install unzip/);
  assert.equal(r.log, '');

  const w2 = world();
  allStubs(w2, { fnm: null, unzip: '' });
  const r2 = run(w2, 'check_prereqs', { WB_OS: 'linux' });
  assert.equal(r2.status, 0, r2.stderr);
});

test('a failing claude update is a warning when the installed version is new enough', { skip }, () => {
  const w = world();
  allStubs(w, { claude: `[ "$1" = update ] && exit 1\n${CLAUDE_OK}` });
  const r = run(w, 'main --yes', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^==> Claude Code 2\.1\.334: claude update failed/m);
  assert.match(r.log, /workbench-profile apply /);
});

test('--dry-run with Claude Code too old says it would update it, not install it', { skip }, () => {
  const w = world();
  allStubs(w, { claude: `[ "$1" = --version ] && echo "2.1.99 (Claude Code)"; exit 0` });
  const r = run(w, 'main --dry-run', { WB_TTY: '/nonexistent' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /^==> Dry run: would update Claude Code first; stopping before the plan$/m);
  assert.doesNotMatch(r.stderr, /would install Claude Code/);
  assert.doesNotMatch(r.log, /^claude update/m);
  assert.doesNotMatch(r.log, /workbench-profile/);
});

test('run as a script, main never reads stdin; prompts still read the terminal', { skip }, () => {
  const w = world();
  allStubs(w, { fnm: `${FNM_22}`.replace('exit 0', 'case "$4" in *workbench-profile) IFS= read -r x; echo "stdin:[$x]" >> "$WB_STUB_LOG";; esac\nexit 0') });
  const r = spawnSync(bashPath, [script, '--dry-run'], {
    encoding: 'utf8',
    input: 'leaked line\n',
    env: { HOME: w.home, PATH: `${w.stubs}:${w.sys}`, TMPDIR: w.tmp, WB_STUB_LOG: w.log, SHELL: '/bin/bash', WB_TTY: '/nonexistent' },
  });
  assert.equal(r.status, 0, r.stderr);
  const log = readFileSync(w.log, 'utf8');
  assert.match(log, /workbench-profile apply /);
  assert.match(log, /^stdin:\[\]$/m);

  const tty = join(w.base, 'tty');
  writeFileSync(tty, 'y\n');
  const a = run(w, 'need_tty </dev/null && ask "Go?" </dev/null && echo asked-yes', { WB_TTY: tty });
  assert.equal(a.status, 0, a.stderr);
  assert.match(a.stdout, /asked-yes/);
});

test('check_prereqs on macOS asks xcode-select -p, not git: the /usr/bin/git stub does not count', { skip }, () => {
  const w = world();
  stub(w, 'git', '');
  stub(w, 'xcode-select', '[ "$1" = -p ] && exit 2; exit 0');
  const r = run(w, 'WB_OS=macos; check_prereqs');
  assert.equal(r.status, 1);
  assert.match(r.log, /^xcode-select -p$/m);
  assert.match(r.log, /^xcode-select --install$/m);
  assert.match(r.stderr, /command line tools installer has started/);
  const ok = world();
  stub(ok, 'git', '');
  stub(ok, 'xcode-select', 'echo /Library/Developer/CommandLineTools');
  const r2 = run(ok, 'WB_OS=macos; check_prereqs');
  assert.equal(r2.status, 0, r2.stderr);
  assert.doesNotMatch(r2.log, /--install/);
});
