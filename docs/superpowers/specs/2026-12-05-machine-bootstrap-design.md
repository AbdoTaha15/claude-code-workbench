# Machine bootstrap: one command to set up Claude Code on a new machine

Date: 2026-12-05 · Status: draft for approval (after builder review) · Target: Claude Code v2.1.334

## 1. Intent

The owner sets up Claude Code on several machines of their own: Linux and WSL distros, native Windows, and macOS. Today each machine is set up by hand: install Claude Code, get Node working, sign in, add marketplaces, install plugins, add MCP servers, copy skills, edit settings, run the workbench setup steps. It is slow, and the machines drift apart.

They want one command per machine that brings it to a known setup, and that is safe to run again to bring the machine up to date. The setup they want can come from a profile of their own. Without a profile, the command still sets up a sensible default.

This is for the owner's own machines. It is not a product for the public. The scripts live in the public workbench repo so any of the owner's machines can fetch them without credentials, but they are written and tested for the owner's use.

Success looks like this. On a fresh machine, one pasted line installs Claude Code, sets up Node through fnm, signs in, shows a plan, and after one "yes" leaves the machine matching the profile. Running it again a week later changes only what is missing or out of date. If something goes wrong, the changes can be undone.

## 2. Goals, non-goals, anti-goals

Goals
- One command per OS family: `bootstrap.sh` for Linux, WSL and macOS, and `bootstrap.ps1` for native Windows.
- Install Claude Code if it is missing, or update it, with the official installer.
- Make Node 20 or later available through a version manager (fnm by preference), so that Claude Code's hooks find `node` however Claude Code is started.
- Sign in to Claude if not already signed in.
- Apply an optional profile: marketplaces, plugins, MCP servers, claude.ai connectors, skills, user settings, and the user-wide workbench setup steps.
- Without a profile, apply a built-in default profile.
- Show a plan, ask once, then apply. Re-running is safe and changes only what differs.
- Record every change so it can be undone.
- `/workbench:profile export` writes the current machine's setup out as a profile.

Non-goals
- A GUI, a wizard or a public installer product.
- Project-level setup. Nothing is written inside a project folder. The project-level workbench steps (`lsp`, `memory-scaffold`) are not part of a profile.
- Removing things the profile does not list. A run only adds and updates.
- Storing or syncing secrets. Secrets come from environment variables that the owner sets up themselves.
- Signing in to connectors or OAuth MCP servers. That needs a browser, and stays with the owner in `/mcp`.
- Managing project-pinned Node versions (`.nvmrc`, `.node-version`).

Anti-goals: these would make it a failure even if it technically works.
- Changing the owner's Node setup behind their back: replacing their manager, changing their default version without asking, or removing versions.
- Writing a secret value into the profile, or into the public repo.
- Needing an SSH key to fetch anything. An earlier install on another machine failed on exactly this.
- Silently overwriting a file or setting that the owner had changed by hand.
- A run that leaves the machine half set up with no record of what it did.

## 3. Constraints

- Claude Code's hooks run `node` from Claude Code's own environment. On Windows, Desktop does not read PowerShell profiles, so `node` must be on the user PATH. On macOS and Linux, Desktop reads what the login shell exports. A VS Code window opened from the Dock may not inherit the shell's environment. (Official docs, checked 2026-12-05.)
- fnm puts `node` on PATH through a folder it creates for each shell (`fnm_multishells/...`), which exists only after `fnm env` has run in that shell. Its `aliases/default` folder does not change when the owner switches the default version.
- nvm has no folder like that on macOS and Linux. Its default alias is a file, and each version has its own folder.
- The workbench scripts need Node 20 or later and, on native Windows, Git Bash (see `docs/compatibility.md`).
- Each Windows install and each WSL distro is its own machine with its own `~/.claude`. Each runs the bootstrap separately.
- Fetching the profile and the workbench repo uses HTTPS only. A private profile repo authenticates through Git's credential manager (Git for Windows ships it; macOS uses the keychain helper; on Linux the owner's own git setup applies).
- Nothing personal goes into the public repo: no emails, home paths, usernames or private repo names, in examples or tests either. `scripts/privacy-scan.mjs` must pass.
- The existing `ledger.json` format (`version: 1`, file and JSON entries) and `workbench-undo` must keep working on ledgers written by this feature.
- Official first: use Claude Code's own CLI (`claude plugin …`, `claude mcp …`, `claude auth …`) and the official installers rather than editing Claude Code's internal files.

## 4. Approaches

Three ways were considered. The owner picked A.

- **A. Thin starter scripts plus one Node program (chosen).** `bootstrap.sh` and `bootstrap.ps1` do only what must happen before Node exists: install Claude Code, set up Node through the manager, sign in, fetch the code. A single Node program then reads the profile, plans, applies and records. One tested implementation covers every OS and reuses the existing ledger and undo. The cost is installing Node (and Git on Windows) first, which the workbench plugins need on these machines anyway.
- **B. Shell scripts only.** Each script reads and applies the profile itself, with no Node needed. Rejected: the same logic would be written twice (bash and PowerShell), bash needs `jq` to read JSON, the two would drift apart, and nothing would hook into the existing undo.
- **C. Let Claude do it.** The scripts install and sign in, then run `claude -p` with the profile as the prompt. Rejected: every run can come out different, it costs tokens, and its changes are hard to check or undo.

## 5. Design

### 5.1 Parts

| Part | Where | Job |
| --- | --- | --- |
| `bootstrap.sh` | `bootstrap/` in the public repo | Linux, WSL and macOS starter |
| `bootstrap.ps1` | `bootstrap/` | Native Windows starter |
| `default.json` | `plugins/workbench/profiles/` | The profile used when none is given |
| `workbench-profile` | `plugins/workbench/bin/` | The Node program: `plan`, `apply`, `undo`, `export` |
| `lib/profile/*.mjs` | `plugins/workbench/lib/` | Profile reading, validation, planning, applying |
| `profile` skill | `plugins/workbench/skills/profile/` | `/workbench:profile` inside Claude Code: export, and showing what differs from a profile |

The Node program lives in the workbench plugin so that `/workbench:profile` can use it inside Claude Code. The bootstrap gets the same code by fetching the public repo, because the plugin isn't installed yet on a fresh machine.

### 5.2 The command

Linux, WSL, macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/AbdoTaha15/claude-code-workbench/main/bootstrap/bootstrap.sh | bash -s -- [--profile <source>] [--node-manager fnm|nvm] [--yes] [--dry-run]
```

Windows (PowerShell): the same options through a script block, for example `& ([scriptblock]::Create((irm <url>/bootstrap.ps1))) -Profile <source>`.

`--node-manager` (default `fnm`) is the manager to install when none is installed. It is a starter option, not a profile key, because the starter sets up Node before anything can read the profile.

Under `curl | bash`, stdin is the script, so prompts (and `claude auth login`) read from `/dev/tty`. If there is no terminal (for example SSH without `-t`): without `--yes`, the starter stops before changing anything and says to re-run with `--yes` or in a terminal. If sign-in is needed and there's no terminal, it stops and says to run `claude auth login` first.

`<source>` is one of:
- an HTTPS git URL, optionally with `#<ref>` (the profile is `profile.json` at the repo root);
- a local folder that holds `profile.json`;
- a local `.json` file.

With no `--profile`, the built-in default profile is used. `--dry-run` stops after showing the plan. `--yes` applies without asking.

### 5.3 What the starter does, in order

1. **Prerequisites.**
   - Linux and WSL: `curl` and `git` must exist; if either is missing, say how to install it and stop.
   - macOS: if `git` is missing, start `xcode-select --install`, say so, and stop.
   - Windows: use `winget` to install Git for Windows if it is missing (this also provides Git Bash). If `winget` itself is missing, say so and stop.
2. **Claude Code.** If `claude` is missing, run the official installer (`curl -fsSL https://claude.ai/install.sh | bash`, or `irm https://claude.ai/install.ps1 | iex`). If it is present, update it (`claude update`). Then check that `claude --version` meets the workbench `engines` floor (2.1.334).
3. **Node, through a version manager.**
   1. Find the manager:
      - fnm, if it is installed, even when nvm is installed too (leave nvm alone);
      - otherwise nvm (nvm-windows on Windows);
      - otherwise install the manager named by `--node-manager` (fnm by default). For fnm, use the official way (`winget install Schniz.fnm` on Windows; Homebrew on macOS if `brew` exists, else fnm's install script; fnm's install script on Linux) and add fnm's documented shell line to the owner's shell startup file if it isn't there.
   2. If the manager's default Node is 20 or later, keep it. Otherwise ask, then install the current LTS and make it the default. With `--yes`, install without asking.
   3. Run the Node program through the manager (`fnm exec --using=default node …`, or nvm's equivalent), so it works in a fresh shell where the shell setup hasn't loaded.
   4. Make `node` reachable for Claude Code however it starts:
      - Windows with fnm: add `%APPDATA%\fnm\aliases\default` to the user PATH if it isn't there.
      - Windows with nvm-windows: its `NVM_SYMLINK` folder must be on the user PATH; add it if missing.
      - macOS and Linux with fnm: the shell line covers the terminal and Desktop. Nothing more is written.
      - macOS and Linux with nvm: there is no folder that stays put, so do nothing extra. Warn that hooks only see Node in shells where nvm has loaded, and that fnm avoids this.
   5. Record the manager and version in the plan output.
4. **Sign-in.** If `claude auth status` exits 0, or `ANTHROPIC_API_KEY` is set, skip. Otherwise run `claude auth login` (interactive). `--console` is passed through for API-billing sign-in.
5. **Fetch the code.** Clone or update the public workbench repo over HTTPS into `~/.claude/workbench/bootstrap/workbench`, at the same ref the starter script came from (default `main`). Fetch the profile source, if it is a git URL, into `~/.claude/workbench/bootstrap/profile`.
6. **Hand over** to `workbench-profile apply --profile <resolved path> [--yes] [--dry-run]`.

Each step prints one line saying what it found and what it did. If a step fails, the starter stops, says which step failed and why, and changes nothing more. Everything done so far stays recorded.

### 5.4 The profile

One JSON file, `profile.json`. It is JSON so the Node program needs no extra packages. Every key is optional, and an unknown key is an error, which catches typos.

```json
{
  "version": 1,
  "node": { "version": "lts" },
  "marketplaces": ["https://github.com/AbdoTaha15/claude-code-workbench.git", "https://github.com/anthropics/claude-plugins-official.git"],
  "plugins": ["workbench-suite@workbench", "superpowers@claude-plugins-official"],
  "mcpServers": {
    "github": { "type": "http", "url": "https://…", "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" } },
    "local-tool": { "command": "…", "args": ["…"], "env": { "API_KEY": "${API_KEY}" } }
  },
  "connectors": ["<connector name>"],
  "skills": ["skills/<skill-folder>"],
  "settings": { "model": "opus", "permissions": { "deny": ["…"] } },
  "workbench": ["karpathy", "statusline", "deny-rules", "intel"],
  "os": {
    "windows": { "mcpServers": { "local-tool": { "command": "…\\tool.exe" } } },
    "macos": { "settings": { "…": "…" } }
  }
}
```

| Key | Meaning |
| --- | --- |
| `node.version` | `lts` (default) or a major version such as `22`. Must be 20 or later. The starter makes sure some Node 20+ is the default. Then the Node program checks this key and, if the default is a different major version, plans "set the default Node to N" through the manager the starter found (passed to it as `--node-manager-found`). |
| `marketplaces` | Marketplace sources, added user-wide. HTTPS URLs only. The planner matches a URL to an installed marketplace by the source URL recorded in `known_marketplaces.json`, and takes the marketplace's name from there (for `present` and for the inverse `marketplace remove <name>`). |
| `plugins` | `name@marketplace` ids, installed user-wide. |
| `mcpServers` | User-scope MCP servers, in the same shape as Claude Code's own MCP config. `${NAME}` in `env` or `headers` comes from the environment. |
| `connectors` | claude.ai connectors to add. The owner signs in to each one in `/mcp`. |
| `skills` | Folders inside the profile repo, each copied to `~/.claude/skills/<folder name>/`. |
| `settings` | Keys merged into `~/.claude/settings.json`. Objects merge key by key, arrays get missing values added, and any other value is set. |
| `workbench` | The user-wide workbench setup steps to run: `karpathy`, `statusline`, `deny-rules`, `intel`. `lsp` and `memory-scaffold` are refused (they are per project). |
| `os` | Optional per-OS sections, keyed `linux` (WSL counts as linux), `macos` and `windows`. Each holds any of the keys above. The current OS's section is merged over the base, using the same rules as `settings`: objects key by key, arrays add missing values, anything else replaces. This lets one profile serve every machine. |

`default-profile.json` (no profile given) contains:
- `node` version `lts`;
- the workbench marketplace, and the official marketplace as an HTTPS URL, because `workbench-suite` depends on `superpowers@claude-plugins-official` and a fresh machine has not registered that marketplace yet;
- `workbench-suite@workbench`;
- the workbench steps `karpathy`, `statusline` and `deny-rules`.

`intel` is left out because it installs outside tools, so it has to be asked for.

### 5.5 `workbench-profile plan` and `apply`

1. **Read and validate** the profile. Any error (bad JSON, unknown key, a project-level step, a non-HTTPS marketplace, a skill folder outside the profile repo) stops the run before anything changes, with the key path in the message.
2. **Read the current state:**
   - `~/.claude/plugins/known_marketplaces.json` and `installed_plugins.json`;
   - user-scope MCP servers (`claude mcp list` / `claude mcp get`, or the documented user config, whichever is reliable);
   - `~/.claude/settings.json`;
   - `~/.claude/skills/`.
3. **Plan.** For each item, classify it as:
   - `present`: already there and the same;
   - `add`: missing;
   - `update`: there, but different from the profile;
   - `skip`, with a reason: for example a secret variable that isn't set, a skill folder that exists with hand-made changes, or a plugin installed from another marketplace.

   Show the plan grouped by section, with counts. Secret values are never printed.

   **Replacing the owner's values.** An `update` to a settings value or a skill file replaces whatever is there now, and the machine has no record of whether the owner typed it or an older profile did. So every such update is listed one by one in the plan: the settings path with its current and new value, or the skill files that would change. It is marked "replaces your value". The single "yes" covers them, because they have been shown. With `--yes`, they are applied, and the report lists them again. Nothing is replaced without appearing in the plan, and every replacement is recorded in the ledger, so undo can bring the old value back. The `statusline` step's replacement of an existing `statusLine` is shown the same way.

   **Update checks.** Every run also updates Claude Code, the profile's marketplaces and the profile's plugins to their latest versions. These are listed separately as "update checks", not counted as changes, and not undone. A second run right after the first plans no changes, only these checks.
4. **Ask once:** "Apply N changes?" With `--yes`, don't ask. With `--dry-run`, stop here.
5. **Apply in a fixed order:** marketplaces, plugins, MCP servers, connectors, skills, settings, then workbench steps. Every item goes through the CLI or the ledger:
   - Marketplaces: `claude plugin marketplace add <url>`, and update existing ones.
   - Plugins: `claude plugin install <id>` (user scope), and update existing ones.
   - MCP servers: `claude mcp add-json <name> '<json>' --scope user` (or the documented equivalent).
   - Connectors: `claude mcp add --web …`, per the docs for this build.
   - Skills: copy each file through `recordAndWriteFile`.
   - Settings: each leaf through `recordAndWriteJson`, with `append-unique` for arrays.
   - Workbench steps: run the step's `plan`, apply its writes through the ledger under the step's own name (for example `karpathy`, `statusline`), exactly as `/workbench:setup` would, and run its `commands`. These are the same commands `/workbench:setup` would ask the owner to run; they appear in the plan, and the single "yes" covers them.
6. **Report** what was applied, skipped and failed. One failed item doesn't stop the others in its section, unless a later item depends on it (a plugin whose marketplace failed to add is skipped). The exit code is non-zero if anything failed.

Re-running: everything `present` is left alone, so a second run right after the first plans nothing (apart from update checks).

### 5.6 Undo

- File and settings changes go through the existing ledger (`~/.claude/workbench/ledger.json`). The profile's own sections use `step: "profile:<section>"`. Workbench steps keep their own step names, as above. `workbench-undo` keeps working as it does today.
- CLI changes go into a separate file, `~/.claude/workbench/profile-ledger.json`. Each record holds the command that ran and its inverse, for example `claude plugin uninstall <id>`, `claude mcp remove <name> --scope user` or `claude plugin marketplace remove <name>`. This covers the `claude plugin …` commands that workbench steps run too (for example the `karpathy` step's install). It is a separate file so the existing ledger's validation never sees an entry kind it doesn't know.
- Only what the run itself added is recorded. Anything that was already there before has no undo entry, and is never removed.
- `workbench-profile undo` shows the plan and, after a yes:
  1. runs the inverse commands, newest first;
  2. reverts the file and settings entries that this feature recorded: the `profile:*` entries, and the entries of the workbench steps it ran, which the profile ledger lists by step name.
- These are not reversed by undo: version updates from the update checks; global tools that steps install (`npm i -g`, `uv tool install` in `intel`); and changes the starter makes outside Claude Code (Node installs, PATH entries, shell lines, Git for Windows). They are listed in the run's report. Removing a tool, a Node version or a PATH entry could break other things.

### 5.7 Secrets

- In the profile, a secret is written `${NAME}`. While planning, each `${NAME}` is looked up in the environment. If a variable is missing, that MCP server is skipped and the plan says which variable is missing.
- What gets stored in Claude Code's config depends on whether Claude Code expands `${NAME}` in user-scope MCP config at runtime. If it does, store the placeholder. If it doesn't, store the resolved value, which is what `claude mcp add` itself would do. The builder must check this against the docs for this build and write down which it is.
- Secret values are never printed, logged or written to the profile or the ledgers. Ledger entries for MCP servers store the server name and the inverse command only.

### 5.8 `export`

`workbench-profile export --out <file>` (and `/workbench:profile export` inside Claude Code) writes the current machine's user-wide setup as a profile:
- marketplaces and user-scope plugins;
- user-scope MCP servers and connectors;
- skills as a list (copying the skill folders into the profile repo is the owner's job, and the export says so);
- the user settings keys, except the ones listed below;
- the workbench steps whose ledger entries exist, found by step name.

Every value under an MCP server's `env` or `headers` becomes `${KEY}` (named after its key; for headers, an upper-snake form of the header name). Project-scope servers and project settings are never exported.

These settings keys are never exported:
- `env` and `apiKeyHelper` (secrets);
- `hooks` and `statusLine` (machine paths; the `statusline` step recreates the status line);
- `enabledPlugins` and `extraKnownMarketplaces` (already covered by `plugins` and `marketplaces`);
- `permissions.allow` (often holds machine paths and one-off approvals);
- any key a workbench step wrote.

Any other value that contains the home folder path is dropped, and the export lists it so the owner can add it by hand under the right `os` section. The builder may add keys to this list. The file is written only where the owner says; nothing is pushed.

### 5.9 Inside Claude Code

The `/workbench:profile` skill offers two things:
- `export`, as above;
- `diff <source>`, which runs `plan --dry-run` and explains what differs.

It does not apply a profile from inside a session. Applying installs plugins and changes settings under the running session, so it belongs in a terminal.

## 6. Error handling

- Every starter step checks its result and stops with a plain message on failure.
- Network failures name the URL that failed.
- A profile repo that needs credentials and can't get them stops at "fetch the profile", with a hint to sign in with Git's credential manager. It never falls back to SSH.
- The Node program never throws a stack trace at the owner. Errors are one line naming the item and the reason.
- A run that is interrupted part-way leaves its ledgers consistent, because each change is recorded before it is made. Running again picks up from where the machine is.

## 7. Testing

- **Unit tests** (`node --test`, in `plugins/workbench/test/`): profile validation, planning against fake homes (`WORKBENCH_HOME`), export with secret redaction, and the undo order. A fake `claude` executable on PATH records the commands it receives and returns canned output, so no test touches a real Claude Code or the network.
- **Starter scripts:** `shellcheck` clean for `bootstrap.sh`, and PSScriptAnalyzer clean for `bootstrap.ps1` where available. Their Node-manager detection is written as small functions that a test can call with a fake PATH and fake home.
- **End to end:** new sections in `docs/e2e-checklist.md`: a fresh WSL distro, native Windows, and macOS (when the owner has one at hand). Each runs with no profile and with a profile, then runs a second time, then undoes.
- `npm test`, `claude plugin validate plugins/workbench` and `node scripts/privacy-scan.mjs` pass.

## 8. Release

- `workbench` goes to 0.3.0, with a CHANGELOG entry and the tag `workbench--v0.3.0`.
- The README gets a short "Set up a new machine" section with the two command lines.
- `docs/compatibility.md` gets a row for the bootstrap per OS.

## 9. Left to the builder

- The exact `claude` subcommands for updating marketplaces and plugins, adding user-scope MCP servers from JSON, and adding connectors. Check them against `claude <cmd> --help` and the docs for v2.1.334 and use the documented ones.
- How to read the current user-scope MCP servers reliably (CLI output vs the user config file).
- The `${NAME}` storage question in 5.7.
- The layout of `lib/profile/` and the output format of `plan` (human-readable by default; a `--json` flag is fine).
- How the starter handles PATH changes within the same PowerShell session after installing Git or fnm.
