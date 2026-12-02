# Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `workbench` Claude Code marketplace: a bundle plus four small plugins (core, Session HQ mod, memory, intel) that set up a user-wide environment with consent and show live agents, cost and phase progress on terminal, Desktop and VS Code.

**Architecture:** One public git repo that is itself a marketplace. Each plugin is self-contained (own data folder, own hooks, own `userConfig`); the only shared location is `~/.claude/workbench/`, created by setup with consent. UI and in-process logic are mods (TypeScript hooks modules); everything that must also work without mods is a Node.js script run by classic hooks or `bin/`.

**Tech Stack:** Claude Code v2.1.334 plugins and mods API (types: `<mod>/.claude-plugin/types/claude-code/index.d.ts` once loaded, or the plugin-authoring skill's `types/claude-code.d.ts`); TypeScript for mods (`claude plugin test`, `tsc -p`); Node.js ≥ 20 ESM `.mjs` scripts with no runtime npm dependencies (`node --test`); GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-03-workbench-design.md` — read it first; this plan argues from it.

## Global Constraints

- `engines: {"claude-code": ">=2.1.334"}` in every plugin manifest.
- Names: marketplace `workbench`; plugins `workbench-suite` (bundle), `workbench` (core), `workbench-hq`, `workbench-memory`, `workbench-intel`. No name may start with `claude-`, `anthropic-` or `cc-plugin-`.
- Scripts: Node.js ≥ 20, ESM `.mjs`, zero runtime dependencies; `#!/usr/bin/env node`. Every script honours `WORKBENCH_HOME` (defaults to `os.homedir()`) so tests run against a temp home. A script that can't do its job exits 0 and prints nothing to stdout (hooks and the status line must never break a session); diagnostics go to stderr.
- Shared folder: `~/.claude/workbench/` holds only `ledger.json`, `statusline.sh`, `hq-root`. Plugins write there only if the folder already exists. Nothing else is written outside a plugin's `${CLAUDE_PLUGIN_DATA}` except setup writes recorded in the ledger.
- Budgets: recurring SessionStart guidance ≤ 1,500 characters; handoff injection ≤ 1,200 characters, `startup` only, notes ≤ 7 days old; handoff notes ≤ 1,200 characters, keep the newest 10 per project; docs cache TTL 24 h; agent polling every 5 s only while a subagent runs.
- Docs URL: `https://code.claude.com/docs/en/<page>.md`.
- Mod data folder: `(await $.process.hookEnv()).CLAUDE_PLUGIN_DATA` (same folder the plugin's classic hooks see as `$CLAUDE_PLUGIN_DATA`).
- Mod hooks never change a task tool call, an Agent call's explicit `model`, or anything of another plugin; observers always `return next(e)` / the awaited result.
- The public repo must contain no personal data: no owner email, private repo names, org details, or copied settings. MIT licence.

## Review Focus

1. **A user's existing `settings.json`** (other keys, an existing `statusLine`, an existing `permissions.deny` list) — setup must keep every unrelated key, ask before replacing `statusLine`, append (not replace) deny rules, and undo must restore the file to semantically identical JSON. Test in Task 5.
2. **No network or a failing docs fetch** (offline, 404, timeout) — `workbench-docs` prints the stale cache labelled as stale, or a one-line "unavailable" note, and exits 0; it never blocks the `delegate` skill. Test in Task 2.
3. **Tasks the mod didn't see created** (session resumed before install, `TaskUpdate` for an unknown id, `TodoWrite`-only sessions, tasks with no `metadata.phase`) — they appear under phase "Tasks"; nothing throws. Test in Task 9.
4. **Crowded or narrow surfaces** (20+ agents, VS Code inline pane under 800 px, an 80-column terminal) — rows truncate with an ellipsis to `bodyColumns`, the agent list shows the newest running agents first and a "+N more" line, nothing wraps mid-row. Test in Task 10.
5. **Status line after uninstall or without Node** (`hq-root` stale, target missing, `node` not on PATH) — the shim prints nothing and exits 0. Test in Task 8.

---

## File structure

```
.claude-plugin/marketplace.json
package.json                          # devDependencies: typescript only; scripts: test, validate, typecheck
scripts/validate-all.sh               # claude plugin validate on marketplace + every plugin
scripts/privacy-scan.mjs              # forbids personal markers listed in scripts/privacy-denylist.txt (gitignored)
test/marketplace.test.mjs
.github/workflows/validate.yml
LICENSE  README.md  docs/
plugins/workbench-suite/.claude-plugin/plugin.json
plugins/workbench/
  .claude-plugin/plugin.json          # userConfig: routing_enabled, model_explore, model_general, model_plan
  hooks/hooks.json                    # modules: ["./register.ts"]; hooks: SessionStart → guidance.mjs
  hooks/guidance.mjs                  # prints the ≤1,500-char guidance
  hooks/register.ts  hooks/routing.ts  hooks/routing.test.ts
  bin/workbench-docs  bin/workbench-setup  bin/workbench-undo  bin/workbench-doctor
  lib/docs-cache.mjs  lib/ledger.mjs  lib/settings-json.mjs  lib/steps/*.mjs  lib/doctor.mjs
  skills/delegate/SKILL.md  skills/setup/SKILL.md  skills/undo/SKILL.md  skills/doctor/SKILL.md
  test/*.test.mjs
plugins/workbench-hq/
  .claude-plugin/plugin.json  types/index.d.ts
  hooks/hooks.json                    # modules: ["./register.tsx"]; hooks: SessionStart → write-root.mjs, PostToolUse/SubagentStart/SubagentStop → track.mjs
  hooks/register.tsx  hooks/model.ts  hooks/view.tsx  hooks/*.test.ts(x)
  hooks/write-root.mjs  hooks/track.mjs
  bin/statusline.mjs  assets/statusline.sh
  test/*.test.mjs
plugins/workbench-memory/
  .claude-plugin/plugin.json  types/index.d.ts
  hooks/hooks.json                    # modules: ["./register.ts"]; hooks: SessionStart → inject.mjs
  hooks/register.ts  hooks/note.ts  hooks/*.test.ts  hooks/inject.mjs
  skills/handoff/SKILL.md  test/*.test.mjs
plugins/workbench-intel/
  .claude-plugin/plugin.json  .mcp.json
```

---

### Task 1: Repo, marketplace, bundle and CI

**Files:**
- Create: `.claude-plugin/marketplace.json`, `plugins/workbench-suite/.claude-plugin/plugin.json`, minimal `plugin.json` for `workbench`, `workbench-hq`, `workbench-memory`, `workbench-intel` (name, version `0.1.0`, description, engines), `package.json`, `scripts/validate-all.sh`, `scripts/privacy-scan.mjs`, `.gitignore` (includes `scripts/privacy-denylist.txt`, `.claude-plugin/types/`, `node_modules/`), `LICENSE` (MIT), `README.md` (stub), `.github/workflows/validate.yml`
- Test: `test/marketplace.test.mjs`

**Interfaces:**
- Produces: plugin folders and names every later task fills in; `npm test` (runs `node --test` over `test/` and `plugins/*/test/`), `npm run validate` (`scripts/validate-all.sh`), `npm run typecheck` (`tsc -p` per mod folder).

- [ ] **Step 1:** `git init` in the repo root (the folder holding `docs/superpowers/`), branch `main`.
- [ ] **Step 2: Write the failing test** `test/marketplace.test.mjs`:
  - `marketplace name is workbench and allows claude-plugins-official` → `m.name === 'workbench'`, `m.allowCrossMarketplaceDependenciesOn` deep-equals `['claude-plugins-official']`.
  - `lists the five local plugins by relative path` → entries `workbench-suite`, `workbench`, `workbench-hq`, `workbench-memory`, `workbench-intel` each with `source === './plugins/<name>'`.
  - `lists karpathy skills from github` → entry `andrej-karpathy-skills` with `source` deep-equal `{source:'github', repo:'forrestchang/andrej-karpathy-skills'}`.
  - `bundle depends on core, hq, memory, karpathy and superpowers, not intel` → `workbench-suite` manifest `dependencies` set-equals `['workbench','workbench-hq','workbench-memory','andrej-karpathy-skills','superpowers@claude-plugins-official']`.
  - `every plugin declares engines >=2.1.334 and an allowed name` → for every `plugins/*/.claude-plugin/plugin.json`: `engines['claude-code'] === '>=2.1.334'`, name not matching `/^(claude-|anthropic-|cc-plugin-)/`.
- [ ] **Step 3:** Run `node --test test/` → FAIL (files missing).
- [ ] **Step 4:** Create the files listed above. The privacy scan reads newline-separated literals from `scripts/privacy-denylist.txt` (absent in CI → it checks only generic patterns: email addresses other than `noreply@`, `/home/<user>/` paths) and fails on any match in tracked files.
- [ ] **Step 5:** Run `npm test` → PASS; run `npm run validate` → `claude plugin validate` reports no errors for the marketplace and each plugin.
- [ ] **Step 6:** CI workflow runs `npm ci`, `npm test`, `npm run typecheck`, `node scripts/privacy-scan.mjs`, and `npm run validate` when `claude` is installable in CI (install with the official installer; if that isn't possible in Actions, leave validate as a documented local pre-push step and note it in README).
- [ ] **Step 7: Commit** `chore: scaffold workbench marketplace, bundle and CI`.

### Task 2: `workbench-docs` — live docs with 24 h cache

**Files:**
- Create: `plugins/workbench/lib/docs-cache.mjs`, `plugins/workbench/bin/workbench-docs`
- Test: `plugins/workbench/test/docs-cache.test.mjs`

**Interfaces:**
- Produces: CLI `workbench-docs <page> [<page>…]` → stdout, one block per page: a header line `=== <page> · fresh <ISO> ===` | `=== <page> · cached <ISO> ===` | `=== <page> · STALE cache from <ISO> (fetch failed) ===` | `=== <page> · unavailable (offline, no cache) ===`, then the page text. Always exit 0.
- `getPage(page: string, opts: {cacheDir: string, baseUrl: string, ttlMs: number, now: number, fetchImpl: typeof fetch}) => Promise<{text: string|null, state: 'fresh'|'cached'|'stale'|'unavailable', fetchedAt: number|null}>`.
- Env: `WORKBENCH_DOCS_BASE` (default `https://code.claude.com/docs/en`), cache dir `$CLAUDE_PLUGIN_DATA/docs` else `$WORKBENCH_HOME/.cache/workbench/docs`. Page names must match `/^[a-z0-9][a-z0-9/-]*$/`; others → `unavailable` without fetching.

- [ ] **Step 1: Write failing tests** with a stub `fetchImpl` and fixed `now`:
  - `fetches and caches a page` → state `fresh`, cache file `<cacheDir>/sub-agents.md` written, `fetchImpl` called with `<base>/sub-agents.md`.
  - `serves cache within 24 h without fetching` → second call at `now + 23h` → `cached`, fetch count unchanged.
  - `refetches after 24 h` → at `now + 25h` → `fresh`.
  - `falls back to stale cache when fetch fails` (Review Focus 2) → fetch rejects / returns 404 at `now + 25h` → state `stale`, text is the old copy.
  - `reports unavailable with no cache and no network` → `unavailable`, text `null`.
  - `rejects unsafe page names` → `'../x'` → `unavailable`, no fetch.
  - `CLI exits 0 and prints headers` → spawn the bin with `WORKBENCH_DOCS_BASE` pointing at a local `http.createServer` serving one page; assert exit code 0 and header lines.
- [ ] **Step 2:** `node --test plugins/workbench/test/docs-cache.test.mjs` → FAIL.
- [ ] **Step 3:** Implement `getPage` and the CLI (`fetch` with a 10 s `AbortSignal.timeout`; write cache atomically via temp file + rename; store fetch time in a sidecar `<page>.json`).
- [ ] **Step 4:** Run tests → PASS.
- [ ] **Step 5: Commit** `feat(workbench): live docs fetch with 24h cache`.

### Task 3: Core guidance hook and `delegate` skill

**Files:**
- Create: `plugins/workbench/hooks/guidance.mjs`, `plugins/workbench/hooks/hooks.json` (SessionStart, matcher `startup|resume|clear|compact`, exec form `node ${CLAUDE_PLUGIN_ROOT}/hooks/guidance.mjs`), `plugins/workbench/skills/delegate/SKILL.md`
- Modify: `plugins/workbench/.claude-plugin/plugin.json` (add `userConfig`)
- Test: `plugins/workbench/test/guidance.test.mjs`

**Interfaces:**
- Produces `userConfig` keys used by Task 4 and the skill: `routing_enabled` (boolean, default `true`), `model_explore` (string, options `haiku|sonnet|opus|fable`, default `haiku`), `model_general` (same options, default `sonnet`), `model_plan` (same options, default `opus`).

- [ ] **Step 1: Write failing tests:**
  - `guidance stays within 1500 characters` → stdout length ≤ 1500.
  - `guidance names model, effort, the delegate skill and metadata.phase` → stdout contains `model`, `effort`, `delegate`, `metadata.phase`.
  - `skill references the docs script and routing options` → `SKILL.md` contains `workbench-docs sub-agents model-config`, `${user_config.model_explore}`, `${user_config.model_general}`, `${user_config.model_plan}`, and frontmatter `name: delegate` with a `description`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Write the guidance (spec §6.2 bullets) and the skill: run `workbench-docs sub-agents model-config` first, trust fetched docs over memory, the routing table of spec §6.5 using the `${user_config.*}` values, always pass `model` and `effort`, self-contained briefs, prefer SendMessage to continue a finished agent.
- [ ] **Step 4:** Run tests → PASS; `claude plugin validate plugins/workbench` → no errors.
- [ ] **Step 5: Commit** `feat(workbench): session guidance and delegate skill`.

### Task 4: Routing mod (`agent.spawn`)

**Files:**
- Create: `plugins/workbench/hooks/routing.ts`, `plugins/workbench/hooks/register.ts`
- Modify: `plugins/workbench/hooks/hooks.json` (add `"modules": ["./register.ts"]`)
- Test: `plugins/workbench/hooks/routing.test.ts`

**Interfaces:**
- Consumes: Task 3 `userConfig` keys, received as `register(on, options)`.
- Produces: `chooseModel(input: {subagentType: string; model?: string; fork: boolean; isTeammate?: true; workflow?: unknown}, cfg: {enabled: boolean; explore: string; general: string; plan: string}, forced: boolean) => string | undefined`.

- [ ] **Step 1: Write failing tests** (`claude plugin test plugins/workbench`):
  - `fills a missing model for Explore, general-purpose and Plan` → `haiku`, `sonnet`, `opus` with default options.
  - `never overrides an explicit model` → input `model: 'opus'` for `Explore` → hook passes `model: 'opus'` through.
  - `leaves plugin and custom agents alone` → `superpowers:code-reviewer`, `my-agent` → `undefined`.
  - `skips forks, teammates and workflow agents` → each → `undefined`.
  - `stands down when the subagent model is forced` → `forced = true` → `undefined`.
  - `respects the off switch` → `enabled: false` → `undefined`.
  - `hook rewrites the spawn` → raise `agent.spawn` for `Explore` without model through the test kit → the event `next` receives has `model: 'haiku'`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement `chooseModel` and the hook: `forced` is true when `await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL')` or `…_FORCE` is non-empty, or `$.settings.get` shows either under `env`. Guard with `.catch(($, e, next) => next(e))` so a failure never blocks a spawn.
- [ ] **Step 4:** Run tests → PASS; `npm run typecheck` → no errors.
- [ ] **Step 5: Commit** `feat(workbench): default models for built-in subagents`.

### Task 5: Ledger, settings writes and undo

**Files:**
- Create: `plugins/workbench/lib/ledger.mjs`, `plugins/workbench/lib/settings-json.mjs`, `plugins/workbench/bin/workbench-undo`
- Test: `plugins/workbench/test/ledger.test.mjs`

**Interfaces:**
- Produces (used by Tasks 6–7):
  - `workbenchDir(home) => string` (`<home>/.claude/workbench`).
  - `recordAndWriteJson(home, {step: string, file: string, pointer: string, value: unknown, mode: 'set'|'append-unique'}) => Promise<void>` — reads the JSON file (missing → `{}`), records `{step, file, pointer, existed, previous}` in `ledger.json` before writing, writes atomically, keeps all other keys.
  - `recordAndWriteFile(home, {step, file, content, executable?: boolean}) => Promise<void>` — records previous content or absence.
  - `undoAll(home, {apply: boolean}) => Promise<{reverted: Entry[]}>` — reverts in reverse order; for `append-unique` removes only the values it added; then deletes `workbenchDir`.
  - CLI `workbench-undo [--apply]` prints the plan as JSON without `--apply`.

- [ ] **Step 1: Write failing tests** on a temp `WORKBENCH_HOME`:
  - `set writes a key and keeps the rest` → settings `{model:'x', statusLine:{…}}` → set `/statusLine` → other keys unchanged.
  - `append-unique adds deny rules once` → existing `permissions.deny: ['Read(**/secret)']` → append two rules twice → list has the original plus each rule once.
  - `undo restores the original file` (Review Focus 1) → apply a `set` and an `append-unique` to a settings file that had `statusLine` and a deny list → `undoAll(apply)` → parsed JSON deep-equals the original; `workbench` folder removed.
  - `undo of a file that did not exist deletes it`.
  - `undo without --apply changes nothing` → files untouched, JSON plan printed.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. JSON pointer per RFC 6901; refuse (throw, ledger untouched) if the target file isn't valid JSON.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(workbench): setup ledger and undo`.

### Task 6: Setup steps and the `setup` / `undo` skills

**Files:**
- Create: `plugins/workbench/lib/steps/{lsp,statusline,deny-rules,intel,memory-scaffold}.mjs`, `plugins/workbench/bin/workbench-setup`, `plugins/workbench/skills/setup/SKILL.md`, `plugins/workbench/skills/undo/SKILL.md`
- Test: `plugins/workbench/test/steps.test.mjs`

**Interfaces:**
- Consumes: Task 5 writers.
- Produces: CLI `workbench-setup <step> [--apply] [--cwd <dir>] [--hq-root <dir>] [--areas <a,b>]`, steps `lsp | statusline | deny-rules | intel | memory-scaffold`. Without `--apply` prints `{step, writes:[{file, pointer?, value}], commands:[string], notes:[string]}`; with `--apply` performs `writes` through the ledger and prints what it did. It never runs `commands`: the skill shows them and runs them only after the user says yes.

Step contents (spec §6.7):
- `lsp`: scan `--cwd` (skip `node_modules .git .venv venv build dist target .dart_tool`, stop at 5,000 files); a language counts with ≥ 5 files. Map → official plugin / binary: ts,tsx,js,jsx,mjs,cjs → `typescript-lsp`/`typescript-language-server`; py → `pyright-lsp`/`pyright-langserver`; go → `gopls-lsp`/`gopls`; rs → `rust-analyzer-lsp`/`rust-analyzer`; java → `jdtls-lsp`/`jdtls`; kt → `kotlin-lsp`/`kotlin-lsp`; swift → `swift-lsp`/`sourcekit-lsp`; c,cc,cpp,h,hpp → `clangd-lsp`/`clangd`; cs → `csharp-lsp`/`csharp-ls`; php → `php-lsp`/`intelephense`; rb → `ruby-lsp`/`ruby-lsp`; lua → `lua-lsp`/`lua-language-server`. Binary on PATH → `commands: ['claude plugin install <p>@claude-plugins-official']`; else a note naming the binary. Dart → note "no official LSP; use CodeGraph and Graphify (workbench-intel)". No writes.
- `statusline`: writes `~/.claude/workbench/statusline.sh` (content from `plugins/workbench-hq/assets/statusline.sh`, read via `--hq-root`, else the step reports "install workbench-hq first") and `set /statusLine` in `~/.claude/settings.json` to `{type:'command', command:'~/.claude/workbench/statusline.sh', refreshInterval: 5}`; if a `statusLine` exists, the plan's `notes` shows it and the skill must ask before applying.
- `deny-rules`: `append-unique /permissions/deny` with `Read(**/.env)`, `Read(**/*.pem)`, `Edit(**/.env)`, and Bash rules for `git reset --hard`, `git clean -f`, `git checkout -- .`, `git push --force` — write each in the rule syntax the live `permissions` docs page shows (fetch it with `workbench-docs permissions` while implementing; cover the bare command and the command with trailing arguments).
- `intel`: if `codegraph` missing → command `npm i -g @colbymchenry/codegraph`; if `graphify-mcp` missing → `uv tool install "graphifyy[mcp]"` (or `pipx install "graphifyy[mcp]"` when `uv` is absent); if `~/.claude.json` already has an MCP server whose command is `codegraph` → note "CodeGraph already registered by its own installer; skipping"; final command `claude plugin install workbench-intel@workbench`.
- `memory-scaffold`: only when `--cwd` is inside a git repo and `--areas a,b` is given: writes `.claude/memory/<area>/MEMORY.md` (index header) and `.claude/rules/memory-<area>.md` with `paths:` frontmatter `["<area>/**"]`, through the ledger.

- [ ] **Step 1: Write failing tests** with fixture folders and a fake PATH:
  - `lsp suggests official plugins only for languages with binaries` → fixture with 6 `.ts` and 6 `.py`, PATH has only `pyright-langserver` → one `pyright-lsp` command, one note for `typescript-language-server`.
  - `lsp ignores node_modules and small counts` → 100 `.js` in `node_modules`, 2 `.go` → no suggestions.
  - `lsp notes Dart uses intel` → 6 `.dart` → note mentions CodeGraph and Graphify; no command.
  - `statusline plan shows an existing statusLine and applying replaces it via the ledger`.
  - `deny-rules apply is idempotent`.
  - `intel skips CodeGraph already registered` → `~/.claude.json` with `mcpServers.codegraph.command = 'codegraph'` → note present.
  - `memory-scaffold refuses outside a git repo`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement steps and CLI. Write `skills/setup/SKILL.md`: run each step without `--apply`, show the plan, ask yes/no per step (AskUserQuestion), then `--apply` and run the confirmed `commands`. Order: `lsp`, `statusline`, `deny-rules`, routing (no script: show the current `model_*` values and tell the user where to change them — `/plugin` → workbench → configure, or the VS Code gear — since `userConfig` is Claude Code's own prompt), `intel`, `memory-scaffold` (only if the user asks). Find `--hq-root` from `~/.claude/workbench/hq-root`, else `claude plugin list` output. Write `skills/undo/SKILL.md`: show `workbench-undo`, ask, then `--apply`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(workbench): consented setup steps and skills`.

### Task 7: `doctor`

**Files:**
- Create: `plugins/workbench/lib/doctor.mjs`, `plugins/workbench/bin/workbench-doctor`, `plugins/workbench/skills/doctor/SKILL.md`
- Test: `plugins/workbench/test/doctor.test.mjs`

**Interfaces:**
- Produces: `runDoctor(home, cwd) => Promise<{checks: {id: string, status: 'ok'|'warn'|'info', message: string, fix?: string}[]}>`; CLI prints the JSON, or a text table with `--text`. Read-only.

Checks (ids): `always-on-context` (chars of `~/.claude/CLAUDE.md`, project `CLAUDE.md`/`.claude/CLAUDE.md`, rule files without `paths:`, warn over 8,000), `mcp-count` (warn over 4 enabled servers across `~/.claude.json` and project `.mcp.json`), `mcp-duplicates` (same command registered twice, e.g. codegraph), `plugin-duplicates` (same plugin name installed from two marketplaces in `~/.claude/plugins/installed_plugins.json`, fix = `claude plugin uninstall <name>@<other>`), `lsp-binaries` (enabled `*-lsp@claude-plugins-official` whose binary isn't on PATH), `node` (version ≥ 20), `engines` (`claude --version` vs `>=2.1.334`), `docs-cache` (age of newest cached page), `ledger` (entries left in `~/.claude/workbench/ledger.json` while core is disabled or the target files are gone).

- [ ] **Step 1: Write failing tests** with a fixture home: one test per check id asserting `status` and that `fix` is present on warnings; `doctor writes nothing` (snapshot of the fixture tree before/after is identical).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(workbench): read-only doctor`.

### Task 8: HQ fallback — tracking hooks, status line, shim

**Files:**
- Create: `plugins/workbench-hq/hooks/track.mjs`, `plugins/workbench-hq/hooks/write-root.mjs`, `plugins/workbench-hq/hooks/hooks.json` (classic `hooks`: `SessionStart` → `write-root.mjs`; `PostToolUse` matcher `TaskCreate|TaskUpdate|TodoWrite` and `SubagentStart`, `SubagentStop` → `track.mjs`; exec form with `node`), `plugins/workbench-hq/bin/statusline.mjs`, `plugins/workbench-hq/assets/statusline.sh`
- Test: `plugins/workbench-hq/test/fallback.test.mjs`

**Interfaces:**
- Produces: state file `$CLAUDE_PLUGIN_DATA/state-<session_id>.json` = `{phases: {name: string, done: number, total: number}[], current: {subject: string, activeForm?: string, phase: string} | null, agentsRunning: number, tasks: {id: string, subject: string, status: string, phase: string}[], updatedAt: number}`; files older than 7 days are removed on write.
- `formatStatusLine(input: StatusJson, state: State | null) => string`: segments joined by ` │ `, each omitted when its data is absent: `<model.display_name>·<effort.level>`, `ctx <context_window.used_percentage>%`, `$<cost.total_cost_usd to 2 dp>`, `5h <rate_limits.five_hour.used_percentage>% · wk <rate_limits.seven_day.used_percentage>%` (rounded), `agents <n>●` (n > 0), `P<i>/<count> <phase> <done>/<total>` for the first not-done phase.
- `statusline.sh`: POSIX sh; reads `~/.claude/workbench/hq-root`; if `node` and `<root>/bin/statusline.mjs` exist, `exec node <root>/bin/statusline.mjs`; else `exit 0` with no output.

- [ ] **Step 1: Write failing tests:**
  - `TaskCreate with metadata.phase creates a phased task` → PostToolUse JSON (`tool_name: 'TaskCreate'`, `tool_input.metadata.phase: 'Research'`, task id taken from `tool_response`) → state has phase `Research` total 1.
  - `TaskUpdate to completed counts done; unknown id is added under Tasks` (Review Focus 3).
  - `TodoWrite replaces the list, phase Tasks`.
  - `SubagentStart/Stop adjusts agentsRunning, never below 0`.
  - `formatStatusLine full and minimal inputs` → full sample gives `Opus·high │ ctx 8% │ $0.01 │ 5h 24% · wk 41% │ agents 2● │ P1/2 Research 0/1`; `{model:{display_name:'Opus'}}` alone gives `Opus`.
  - `shim prints nothing when the target is missing` (Review Focus 5) → `hq-root` points at a removed folder → stdout empty, exit 0; same with `PATH` lacking `node`.
  - `write-root writes only when the workbench folder exists`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (read the exact `tool_response` shape for TaskCreate from a real PostToolUse payload logged with `claude --debug`, and pin it in a fixture). **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(workbench-hq): status-line fallback and tracking hooks`.

### Task 9: HQ mod — data model

**Files:**
- Create: `plugins/workbench-hq/types/index.d.ts`, `plugins/workbench-hq/hooks/model.ts`, `plugins/workbench-hq/hooks/register.tsx` (data hooks only in this task)
- Modify: `plugins/workbench-hq/hooks/hooks.json` (add `"modules": ["./register.tsx"]`), `plugins/workbench-hq/.claude-plugin/plugin.json` (`"types": "./types/index.d.ts"`)
- Test: `plugins/workbench-hq/hooks/model.test.ts`

**Interfaces:**
- Produces (Task 10 draws from these):
  - `type Task = {id: string; subject: string; activeForm?: string; status: 'pending'|'in_progress'|'completed'; phase: string; agentId?: string; startedAt?: number; endedAt?: number}`
  - `type Phase = {name: string; done: number; total: number; state: 'done'|'active'|'pending'; tasks: Task[]}`
  - `type AgentVM = {id: string; depth: number; name: string; status: string; model?: string; effort?: string; label: string; tokens: number; spark: string; costUsd?: number; ctxPct?: number; elapsedMs: number}`
  - `applyTaskCall(tasks: Task[], call: {tool: 'TaskCreate'|'TaskUpdate'|'TodoWrite'; input: unknown; resultText?: string; agentId?: string; now: number}) => Task[]`
  - `groupPhases(tasks: Task[]) => Phase[]` (first-seen phase order; active = has `in_progress` or partially done)
  - `sparkline(samples: number[], width = 8) => string` using `▁▂▃▄▅▆▇█`
  - `agentTree(list: AgentInfo[], now: number) => AgentVM[]` (children under `parentId`, depth-first, running before done)
  - `spendByModel(list: AgentInfo[], main: {model: string; costUsd: number}) => {model: string; costUsd: number}[]`
  - State contract (`types/index.d.ts`): `PluginState['workbench-hq'] = { tasks: Shaped<Task[]>; tab: 'phases'|'agents'|'both'; agents: AgentVM[]; usage: {costUsd: number; fiveHourPct?: number; weekPct?: number; model?: string; effort?: string; ctxPct?: number} }`
- Hooks in `register.tsx`: `tool.call` on `TaskCreate|TaskUpdate|TodoWrite` → `await next(e)` then `update` the `tasks` atom (`lasts: "transcript"`); `session.start` starts `$.clock.every(5000, …)` that, while `$.agent.list()` has a running agent or the last poll had one, writes `agents` and `usage` (from `$.session.usage()`), and is idle otherwise.

- [ ] **Step 1: Write failing tests:**
  - `applyTaskCall creates, updates and completes tasks with phases`.
  - `missing phase and unknown update ids land in Tasks` (Review Focus 3).
  - `TodoWrite maps todos to tasks in phase Tasks`.
  - `groupPhases keeps first-seen order and states` → `[Recon done 3/3, Research active 1/3, Mockups pending 0/4]`.
  - `sparkline scales to max` → `[0,4,8] → '▁▅█'`-shaped (first `▁`, last `█`, length 3).
  - `agentTree nests children under parentId and puts running first`.
  - `spendByModel sums subagent cost per model plus main`.
  - `tool.call hook records the task and returns the tool result unchanged` (test kit: raise `TaskCreate`, assert the result object is the one `next` returned and the atom holds one task).
- [ ] **Step 2:** Run `claude plugin test plugins/workbench-hq` → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; typecheck clean.
- [ ] **Step 5: Commit** `feat(workbench-hq): task and agent data model`.

### Task 10: HQ mod — band, pane, agent rows

**Files:**
- Create: `plugins/workbench-hq/hooks/view.tsx`
- Modify: `plugins/workbench-hq/hooks/register.tsx`
- Test: `plugins/workbench-hq/hooks/view.test.tsx`

**Interfaces:**
- Consumes: Task 9 state and functions.
- Produces: command `/workbench-hq:hq` (registered via `$.command.register({name: 'hq', …})`) opening pane id `workbench-hq`; render hooks `AbovePrompt`, `Pane` (`requestId: 'workbench-hq'`), `AgentRow`.
- `bandText(phases: Phase[], usage, agents: AgentVM[]) => string | null` → e.g. `Phase 3/5 Mockups ▓▓▓░░ 6/13 · now: Building desktop pane · ● 2 running ✓ 1 · $5.02 · 5h 34%`; `null` when no tasks and no agents.

Drawing rules (spec §6.3; mockups A, B, C1, C4): one tree per surface from `$.ui.resolve(e)` elements; widths from `e.props.bodyColumns`; Pane tabs `Phases` / `Agents` as Buttons with hotkeys `1`/`2`/`3` (3 = both stacked); done phases collapsed; agent rows show status, name, `model·effort`, elapsed, label, sparkline, tokens, cost; Buttons `Open transcript` → `$.ui.view({agentId})`, `Stop` → `$.tool.call({tool: 'TaskStop', …})` with the agent's id; main-session row from `usage` (no sparkline/label); a `by model` line from `spendByModel`. Agent list capped to fit `viewport.rows`, newest running first, then `+N more`. `AgentRow`: `await next(e)` plus `model·effort  tokens  spark  $cost` (no spark on `desktop`). Give each hook a `.catch` that returns `next(e)`.

- [ ] **Step 1: Write failing UI tests**, each looped over `['terminal','desktop','vscode']`:
  - `band shows phase, progress, agents and cost` → `find({type:'Text', text:/Phase 3\/5 Mockups/})`.
  - `band hidden with no tasks and no agents` → the hook answers `next(e)`.
  - `pane Phases tab lists phases and the active task`.
  - `pressing 2 then 1 switches tabs` (`press` by key).
  - `agent rows truncate to bodyColumns and show +N more` (Review Focus 4) → 25 agents, `bodyColumns: 40`, `viewport.rows: 20` → no Text longer than 40 chars, a `+` more line present.
  - `Stop calls TaskStop with the agent id` (mock `tool.call` and assert input).
  - `AgentRow appends model and cost to the engine row`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; typecheck clean; `claude plugin validate plugins/workbench-hq` clean.
- [ ] **Step 5: Manual check:** `claude --plugin-dir plugins/workbench-hq` in a terminal, start two background subagents and create tagged tasks; confirm band, pane and agent rows. Repeat in the Desktop Code tab (`CLAUDE_CODE_PLUGIN_DIRS`) and VS Code. Note results in the PR description.
- [ ] **Step 6: Commit** `feat(workbench-hq): band, session pane and agent rows`.

### Task 11: Memory — rolling notes, compaction summary, injection, `/handoff`

**Files:**
- Create: `plugins/workbench-memory/types/index.d.ts`, `plugins/workbench-memory/hooks/note.ts`, `plugins/workbench-memory/hooks/register.ts`, `plugins/workbench-memory/hooks/inject.mjs`, `plugins/workbench-memory/hooks/hooks.json` (`modules: ["./register.ts"]`; classic `SessionStart` matcher `startup` → `node ${CLAUDE_PLUGIN_ROOT}/hooks/inject.mjs`), `plugins/workbench-memory/skills/handoff/SKILL.md`
- Test: `plugins/workbench-memory/hooks/note.test.ts`, `plugins/workbench-memory/test/inject.test.mjs`

**Interfaces:**
- Produces:
  - `projectSlug(root: string) => string` (path with `/` → `-`, leading `-` dropped).
  - `scrub(text: string) => string` — replaces with `[redacted]`: `AKIA[0-9A-Z]{16}`, `sk-[A-Za-z0-9_-]{20,}`, `gh[pousr]_[A-Za-z0-9]{30,}`, `xox[abposr]-[A-Za-z0-9-]{10,}`, `-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`, `(password|secret|token|api[_-]?key)\s*[:=]\s*\S+` (case-insensitive).
  - `renderRollingNote({prompt: string; tasks: {subject: string; status: string; phase: string}[]; files: string[]; branch: string | null; now: number}) => string` — sections `Last prompt` (first 300 chars), `Open tasks` (by phase), `Files edited` (max 15), `Branch`, scrubbed, ≤ 1,200 chars.
  - Note files: `$CLAUDE_PLUGIN_DATA/handoff/<slug>/latest.md` (rolling) and `<slug>/<ISO-timestamp>.md` (summaries), newest 10 summaries kept.
  - `inject.mjs`: reads hook stdin `{cwd, source}`; on `startup`, picks the newer of `latest.md` and the newest summary if ≤ 7 days old; prints `Handoff from the last session in this project (<date>):\n<note>` capped at 1,200 chars; else prints nothing.
- Mod hooks: `prompt.submit` (remember last prompt), `tool.call` on `Edit|Write|NotebookEdit` (files) and task tools (tasks), `turn.complete` of the main loop (no `agentId`) → write `latest.md`; `session.compact` → `$.model.complete({model: 'haiku', prompt})` over the last messages plus `latest.md`, scrubbed, ≤ 1,200 chars, written as a summary file; on failure or abort keep `latest.md` only. Every hook passes `next(e)` and is wrapped in `.catch(… next(e))`.

- [ ] **Step 1: Write failing tests:**
  - `scrub redacts each pattern` (one assertion per pattern).
  - `rolling note stays within 1200 chars and lists open tasks by phase`.
  - `turn.complete writes latest.md` (test kit; mock `fs.write`, assert path and content).
  - `compaction writes a summary; a failed model call keeps the rolling note`.
  - `inject prints the newest fresh note only on startup` → `source: 'resume'` → empty; note 8 days old → empty; fresh → header + note, ≤ 1,200 chars.
  - `keeps only the newest 10 summaries`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; `SKILL.md` for `handoff`: summarise the session in ≤ 1,200 chars (same sections), scrub, write via Bash to the summary path. **Step 4:** Run → PASS; typecheck clean.
- [ ] **Step 5: Commit** `feat(workbench-memory): handoff notes`.

### Task 12: Intel plugin

**Files:**
- Create: `plugins/workbench-intel/.mcp.json`
- Modify: `plugins/workbench-intel/.claude-plugin/plugin.json` (description says it needs `codegraph` and `graphify-mcp` on PATH)
- Test: `test/intel.test.mjs`

**Interfaces:** `.mcp.json` = `{"mcpServers": {"codegraph": {"command": "codegraph", "args": ["serve", "--mcp"]}, "graphify": {"command": "graphify-mcp"}}}`. Installed only by setup step `intel` (Task 6); not a bundle dependency.

- [ ] **Step 1: Write failing test:** `intel declares exactly codegraph and graphify servers` and `intel is not a bundle dependency`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Add the file (check `graphify-mcp --help` locally for the graph path argument it needs; if it requires one, take it from `${CLAUDE_PROJECT_DIR}/graphify-out/graph.json`). **Step 4:** Run → PASS; validate clean.
- [ ] **Step 5: Commit** `feat(workbench-intel): CodeGraph and Graphify MCP servers`.

### Task 13: Docs, release and end-to-end check

**Files:**
- Modify: `README.md`; Create: `docs/plugins/{workbench,workbench-hq,workbench-memory,workbench-intel}.md`, `docs/compatibility.md`, `CHANGELOG.md`

- [ ] **Step 1:** README: what it is, install lines (terminal, Desktop, VS Code, JetBrains), "run `/workbench:setup`", "run `/workbench:undo` before uninstalling", dropping a part (remove `workbench-suite` first), the compatibility table from spec §6.8, Node ≥ 20 requirement for fallback features, autoUpdate note for third-party marketplaces, link to the mockups' descriptions (no private links).
- [ ] **Step 2:** End-to-end on a clean temp home: `HOME=$(mktemp -d) claude plugin marketplace add <repo path>` → `claude plugin install workbench-suite@workbench` → start a session, confirm guidance injected, band appears after creating a tagged task, `/workbench:setup` plan prints, `/workbench:doctor` runs, `/workbench:undo --apply` leaves `settings.json` identical. Record the transcript summary in the PR.
- [ ] **Step 3:** `npm test && npm run typecheck && npm run validate && node scripts/privacy-scan.mjs` → all green.
- [ ] **Step 4:** Tag `workbench-suite--v0.1.0`, `workbench--v0.1.0`, `workbench-hq--v0.1.0`, `workbench-memory--v0.1.0`, `workbench-intel--v0.1.0`.
- [ ] **Step 5: Commit** `docs: README, per-plugin docs and changelog`.
- [ ] **Step 6 (owner's go-ahead required):** create the public GitHub repo and push. Ask the owner for the account/name; never push without that answer.
