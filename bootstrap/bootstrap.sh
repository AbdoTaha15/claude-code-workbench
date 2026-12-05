#!/usr/bin/env bash
# Workbench starter for Linux, WSL and macOS: sets up Claude Code, Node and the workbench with one command.
#
#   curl -fsSL https://raw.githubusercontent.com/AbdoTaha15/claude-code-workbench/main/bootstrap/bootstrap.sh \
#     | bash -s -- [--profile <git-url[#ref]|folder|file.json>] [--node-manager fnm|nvm] [--yes] [--dry-run] \
#                  [--console] [--ref <git ref>]
#
# Steps: prerequisites, Claude Code, Node through a version manager, sign-in, fetch the code, hand over to
# `workbench-profile apply`. Each step prints one `==>` line on stderr (stdout carries function results).
# Exit codes: 0 done; 1 a step failed; 2 usage error; 3 a terminal is needed (re-run with --yes or in a terminal).
# --dry-run changes nothing: it fetches into a temp folder (removed on exit) and shows the plan.
# With WB_BOOTSTRAP_LIB=1 the functions are defined and `main` is not run, so tests can source this file.

WB_REPO_URL=https://github.com/AbdoTaha15/claude-code-workbench.git
WB_MIN_CLAUDE=2.1.334
WB_USAGE='usage: bootstrap.sh [--profile <git-url[#ref]|folder|file.json>] [--node-manager fnm|nvm] [--yes] [--dry-run] [--console] [--ref <git ref>]'

say() { printf '==> %s\n' "$*" >&2; }
fail() {
  printf 'bootstrap: %s\n' "$1" >&2
  exit "${2:-1}"
}
have() { command -v "$1" >/dev/null 2>&1; }

detect_os() {
  local os
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=macos ;;
    *) fail "unsupported system $(uname -s); on Windows use bootstrap.ps1" ;;
  esac
  say "System: $os"
  printf '%s\n' "$os"
}

# Succeeds when the terminal can be opened. Under `curl | bash` stdin is the script, so prompts use the terminal.
need_tty() {
  local t="${WB_TTY:-/dev/tty}"
  if { : <"$t"; } 2>/dev/null; then
    say "Terminal: $t"
    return 0
  fi
  say "Terminal: none"
  return 1
}

ask() {
  local ans=''
  printf '%s [y/N] ' "$1" >&2
  IFS= read -r ans <"${WB_TTY:-/dev/tty}" || true
  case "$ans" in [yY] | [yY][eE][sS]) return 0 ;; esac
  return 1
}

check_prereqs() {
  local missing=() t
  if [ "${WB_OS:-}" = macos ]; then
    # /usr/bin/git exists even without the command line tools (it is a stub that offers to install them)
    if ! xcode-select -p >/dev/null 2>&1 || ! have git; then
      [ -n "${WB_DRY:-}" ] && fail "git is missing: run xcode-select --install, then run this again"
      xcode-select --install || true
      fail "git is missing: the Xcode command line tools installer has started; finish it, then run this again"
    fi
    say "Prerequisites: git found"
    return 0
  fi
  for t in curl git; do have "$t" || missing+=("$t"); done
  # fnm's install script unzips its download; check before anything is installed.
  if [ "${WB_WANT_NM:-fnm}" = fnm ] && ! have unzip && [ "$(find_node_manager 2>/dev/null)" = none ]; then
    missing+=(unzip)
  fi
  if [ ${#missing[@]} -gt 0 ]; then
    fail "missing ${missing[*]}: install it with your package manager (for example sudo apt install ${missing[*]}), then run this again"
  fi
  say "Prerequisites: curl and git found"
}

# version_ge A B: A >= B for x.y.z versions.
version_ge() {
  local IFS=. i x y
  local -a a b
  read -r -a a <<<"$1"
  read -r -a b <<<"$2"
  for i in 0 1 2; do
    x=$((10#${a[i]:-0})) y=$((10#${b[i]:-0}))
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
  done
  return 0
}

claude_version() {
  local out
  out=$(claude --version 2>/dev/null) || return 1
  [[ $out =~ ([0-9]+\.[0-9]+\.[0-9]+) ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

# Installs Claude Code if missing, else updates it; then checks the version floor. In a dry run, returns 1 when
# something would be installed or updated to meet the floor.
ensure_claude() {
  local did ver
  WB_CLAUDE_NEED="install Claude Code"
  if ! have claude; then
    if [ -n "${WB_DRY:-}" ]; then
      say "Claude Code: missing; would install Claude Code with the official installer"
      return 1
    fi
    curl -fsSL https://claude.ai/install.sh | bash || fail "Claude Code: the installer from https://claude.ai/install.sh failed"
    export PATH="$HOME/.local/bin:$PATH" # where the official installer puts claude
    have claude || fail "Claude Code: installed, but claude is not on PATH; open a new terminal and run this again"
    did=installed
  elif [ -n "${WB_DRY:-}" ]; then
    did="found (dry run: not updated)"
  else
    if claude update; then
      did=updated
    else
      did="claude update failed; kept the installed version"
    fi
  fi
  ver=$(claude_version) || fail "Claude Code: could not read claude --version"
  if ! version_ge "$ver" "$WB_MIN_CLAUDE"; then
    if [ -n "${WB_DRY:-}" ]; then
      WB_CLAUDE_NEED="update Claude Code"
      say "Claude Code $ver: older than $WB_MIN_CLAUDE; would update Claude Code"
      return 1
    fi
    fail "Claude Code $ver is older than $WB_MIN_CLAUDE, which the workbench needs; run claude update"
  fi
  say "Claude Code $ver: $did"
}

fnm_path() {
  local p
  for p in "$(command -v fnm 2>/dev/null)" "${FNM_DIR:+$FNM_DIR/fnm}" "$HOME/.local/share/fnm/fnm" \
    "$HOME/Library/Application Support/fnm/fnm"; do
    if [ -n "$p" ] && [ -x "$p" ]; then
      printf '%s\n' "$p"
      return 0
    fi
  done
  return 1
}
nvm_dir() { printf '%s\n' "${NVM_DIR:-$HOME/.nvm}"; }

# Prints fnm, nvm or none. fnm wins when both are installed; nvm is left alone.
find_node_manager() {
  local m=none f
  if f=$(fnm_path); then
    m=fnm
    say "Node manager: fnm ($f)"
  elif [ -s "$(nvm_dir)/nvm.sh" ]; then
    m=nvm
    say "Node manager: nvm ($(nvm_dir))"
  else
    say "Node manager: none found"
  fi
  printf '%s\n' "$m"
}

# Adds fnm's documented shell line to the startup file of $SHELL, unless that file already mentions fnm.
# $1 = brew when fnm came from Homebrew (already on PATH).
add_fnm_shell_line() {
  local sh="${SHELL:-}" rc
  sh="${sh##*/}"
  case "$sh" in
    zsh) rc="$HOME/.zshrc" ;;
    bash) if [ "${WB_OS:-}" = macos ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
    *)
      say "Shell setup: ${sh:-unknown shell} is not bash or zsh; add fnm to its startup file yourself (see fnm's README)"
      return 0
      ;;
  esac
  if [ -f "$rc" ] && grep -q fnm "$rc"; then
    say "Shell setup: $rc already mentions fnm"
    return 0
  fi
  {
    printf '\n# fnm (added by the workbench bootstrap)\n'
    # shellcheck disable=SC2016 # written literally, expanded by the shell that reads the file
    [ "${1:-}" = brew ] || printf '%s\n' 'export PATH="$HOME/.local/share/fnm:$PATH"'
    # shellcheck disable=SC2016
    printf 'eval "$(fnm env --use-on-cd --shell %s)"\n' "$sh"
  } >>"$rc" || fail "Shell setup: could not write $rc"
  say "Shell setup: added fnm to $rc"
}

install_fnm() {
  if [ "${WB_OS:-}" = macos ] && have brew; then
    brew install fnm || fail "Node manager: brew install fnm failed"
    add_fnm_shell_line brew
  else
    # On macOS the script defers to Homebrew unless told --force-install (fnm's README documents this case).
    local force=()
    [ "${WB_OS:-}" != macos ] || force=(--force-install)
    curl -fsSL https://fnm.vercel.app/install |
      bash -s -- --install-dir "$HOME/.local/share/fnm" --skip-shell ${force[@]+"${force[@]}"} ||
      fail "Node manager: the fnm installer from https://fnm.vercel.app/install failed"
    add_fnm_shell_line
  fi
}

install_nvm() {
  local dir
  dir=$(nvm_dir)
  mkdir -p "$dir"
  curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | NVM_DIR="$dir" bash ||
    fail "Node manager: the nvm installer from https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh failed"
}

# Sets WB_NM to the manager in use, installing the one named by --node-manager when none is found.
# In a dry run, returns 1 when it would install one.
ensure_node_manager() {
  local want="${WB_WANT_NM:-fnm}"
  WB_NM=$(find_node_manager)
  [ "$WB_NM" != none ] && return 0
  if [ -n "${WB_DRY:-}" ]; then
    say "Node manager: would install $want, then the Node LTS"
    return 1
  fi
  if [ "$want" = fnm ]; then install_fnm; else install_nvm; fi
  WB_NM=$(find_node_manager)
  [ "$WB_NM" = "$want" ] || fail "Node manager: $want was installed but cannot be found"
  say "Node manager: installed $want"
}

# Runs node through the manager, so it works in a fresh shell where the manager's shell setup hasn't loaded.
run_node() {
  local m="${WB_NM:-}" f
  [ -n "$m" ] || m=$(find_node_manager)
  case "$m" in
    fnm)
      f=$(fnm_path) || fail "Node: fnm not found"
      # workbench-profile runs `fnm` by name for the profile's Node item: put fnm's folder on PATH (installed with
      # --skip-shell, it is not on PATH until a new terminal loads the startup line)
      case ":$PATH:" in *":${f%/*}:"*) ;; *) export PATH="${f%/*}:$PATH" ;; esac
      "$f" exec --using=default node "$@"
      ;;
    nvm)
      # shellcheck disable=SC2016 # expanded by the inner bash
      NVM_DIR="$(nvm_dir)" bash -c '. "$NVM_DIR/nvm.sh" && nvm exec --silent default node "$@"' bash "$@"
      ;;
    *) fail "Node: no version manager found" ;;
  esac
}

node_default_major() {
  local out
  if out=$(run_node --version 2>/dev/null) && [[ $out =~ v([0-9]+)\.[0-9]+\.[0-9]+ ]]; then
    say "Node: default is ${BASH_REMATCH[0]}"
    printf '%s\n' "${BASH_REMATCH[1]}"
    return 0
  fi
  say "Node: no default version"
  return 1
}

nvm_note() {
  if [ "${WB_NM:-}" = nvm ]; then
    say "Note: with nvm, hooks only see Node in shells where nvm has loaded; fnm avoids this"
  fi
}

# Keeps a default Node of 20 or newer; otherwise installs the LTS and makes it the default (asking first unless
# --yes). Sets WB_NODE_MAJOR. In a dry run, returns 1 when it would install.
ensure_node() {
  local major f
  major=$(node_default_major) || major=0
  if [ "$major" -ge 20 ]; then
    WB_NODE_MAJOR=$major
    say "Node $major ($WB_NM default): kept"
    nvm_note
    return 0
  fi
  if [ -n "${WB_DRY:-}" ]; then
    say "Node: no default of 20 or newer; would install the Node LTS with $WB_NM"
    return 1
  fi
  if [ -z "${WB_YES:-}" ] && ! ask "Node 20 or newer is needed. Install the current Node LTS with $WB_NM and make it the default?"; then
    fail "Node: 20 or newer is needed and was not installed"
  fi
  case "$WB_NM" in
    fnm) f=$(fnm_path) && "$f" install --lts && "$f" default lts-latest ;;
    # shellcheck disable=SC2016 # expanded by the inner bash
    nvm) NVM_DIR="$(nvm_dir)" bash -c '. "$NVM_DIR/nvm.sh" && nvm install --lts && nvm alias default "lts/*"' ;;
    *) false ;;
  esac || fail "Node: installing the LTS with $WB_NM failed"
  major=$(node_default_major) || major=0
  [ "$major" -ge 20 ] || fail "Node: the default is still not 20 or newer after installing the LTS"
  WB_NODE_MAJOR=$major
  say "Node $major ($WB_NM default): installed the LTS"
  nvm_note
}

ensure_signed_in() {
  local args=(auth login)
  if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
    say "Sign-in: ANTHROPIC_API_KEY is set; skipped"
    return 0
  fi
  if claude auth status >/dev/null 2>&1; then
    say "Sign-in: already signed in"
    return 0
  fi
  if [ -n "${WB_DRY:-}" ]; then
    say "Sign-in: not signed in; would run claude auth login"
    return 0
  fi
  need_tty 2>/dev/null || fail "Sign-in: needed, and there is no terminal; run claude auth login first, then run this again" 3
  [ -z "${WB_CONSOLE:-}" ] || args+=(--console)
  claude "${args[@]}" <"${WB_TTY:-/dev/tty}" || fail "Sign-in: claude auth login failed"
  say "Sign-in: signed in"
}

# fetch_repo <https-url> <dir> [ref]: shallow clone, or update in place. HTTPS only; SSH can never be used.
fetch_repo() {
  # ${branch[@]+...}: bash 3.2 (macOS) treats an empty array as unset under set -u.
  local url="$1" dir="$2" ref="${3:-}" branch=()
  case "$url" in
    https://*) ;;
    *) fail "refusing $url: only https:// git URLs are fetched, never SSH" 2 ;;
  esac
  case "$ref" in -*) fail "refusing ref $ref" 2 ;; esac
  [ -z "$ref" ] || branch=(--branch "$ref")
  if [ -d "$dir/.git" ]; then
    wb_git -C "$dir" remote set-url origin "$url" &&
      wb_git -C "$dir" fetch --depth 1 origin "${ref:-HEAD}" &&
      wb_git -C "$dir" reset --hard FETCH_HEAD
  elif [ -e "$dir" ]; then
    fail "$dir exists and is not a git checkout; move it away, then run this again"
  else
    mkdir -p "${dir%/*}" && wb_git clone --depth 1 ${branch[@]+"${branch[@]}"} "$url" "$dir"
  fi || fail "could not fetch $url${ref:+ ($ref)}; check the network, and for a private repo sign in with Git's credential manager"
  say "Fetched $url${ref:+ at $ref} into $dir"
}
wb_git() { GIT_TERMINAL_PROMPT=1 GIT_SSH_COMMAND=false GIT_ALLOW_PROTOCOL=https git "$@"; }

# Refuses a --profile source that isn't an https:// git URL, a folder with profile.json or a .json file (exit 2).
check_profile_source() {
  local src="$1"
  case "$src" in
    '' | https://*) return 0 ;;
    *://* | git@*) fail "--profile: refusing $src; use an https:// git URL, a folder or a .json file" 2 ;;
  esac
  [[ $src =~ ^[^/]*@[^/]*: ]] && fail "--profile: refusing $src; use an https:// git URL, a folder or a .json file" 2
  if [ -d "$src" ]; then
    [ -f "$src/profile.json" ] || fail "--profile: $src has no profile.json" 2
    return 0
  fi
  [ -f "$src" ] && [[ $src == *.json ]] && return 0
  fail "--profile: $src is not an https:// git URL, a folder with profile.json or a .json file" 2
}

# Sets WB_PROFILE_PATH, fetching a git source into $2.
fetch_profile() {
  local src="$1" dir="$2" d
  case "$src" in
    '') WB_PROFILE_PATH="$WB_REPO/plugins/workbench/profiles/default.json" ;;
    https://*)
      if [[ $src == *#* ]]; then fetch_repo "${src%%#*}" "$dir" "${src#*#}"; else fetch_repo "$src" "$dir"; fi
      WB_PROFILE_PATH="$dir/profile.json"
      [ -f "$WB_PROFILE_PATH" ] || fail "--profile: ${src%%#*} has no profile.json at its root"
      ;;
    *)
      if [ -d "$src" ]; then
        WB_PROFILE_PATH="$(CDPATH='' cd -- "$src" && pwd)/profile.json"
      else
        d=.
        [[ $src == */* ]] && d="${src%/*}"
        WB_PROFILE_PATH="$(CDPATH='' cd -- "${d:-/}" && pwd)/${src##*/}"
      fi
      ;;
  esac
  say "Profile: $WB_PROFILE_PATH"
}

cleanup_tmp() {
  if [ -n "${WB_TMP:-}" ] && [ -d "$WB_TMP" ]; then rm -rf -- "$WB_TMP"; fi
}

main() {
  set -euo pipefail
  WB_DRY='' WB_YES='' WB_CONSOLE='' WB_REF=main WB_PROFILE_SRC='' WB_WANT_NM=fnm WB_TMP=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --yes) WB_YES=1 ;;
      --dry-run) WB_DRY=1 ;;
      --console) WB_CONSOLE=1 ;;
      --profile | --node-manager | --ref)
        if [ $# -lt 2 ] || [ -z "$2" ] || [[ $2 == --* ]]; then fail "$1 needs a value; $WB_USAGE" 2; fi
        case "$1" in
          --profile) WB_PROFILE_SRC=$2 ;;
          --node-manager) WB_WANT_NM=$2 ;;
          --ref) WB_REF=$2 ;;
        esac
        shift
        ;;
      *) fail "unknown option $1; $WB_USAGE" 2 ;;
    esac
    shift
  done
  case "$WB_WANT_NM" in fnm | nvm) ;; *) fail "--node-manager must be fnm or nvm" 2 ;; esac
  [[ $WB_REF =~ ^[A-Za-z0-9._][A-Za-z0-9._/-]*$ ]] || fail "--ref: $WB_REF is not a git branch or tag name" 2
  check_profile_source "$WB_PROFILE_SRC"

  WB_OS=$(detect_os)
  if [ -z "$WB_DRY" ] && [ -z "$WB_YES" ] && ! need_tty; then
    fail "there is no terminal to ask on, so nothing was changed; re-run with --yes, or in a terminal (ssh -t)" 3
  fi
  check_prereqs

  local missing=() base rc=0
  ensure_claude || missing+=("$WB_CLAUDE_NEED")
  if ensure_node_manager; then
    ensure_node || missing+=("install the Node LTS")
  else
    missing+=("install $WB_WANT_NM and the Node LTS")
  fi
  if have claude; then ensure_signed_in; fi

  if [ -n "$WB_DRY" ]; then
    WB_TMP=$(mktemp -d)
    trap cleanup_tmp EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    base=$WB_TMP
  else
    base="$HOME/.claude/workbench/bootstrap"
  fi
  WB_REPO="$base/workbench"
  fetch_repo "$WB_REPO_URL" "$WB_REPO" "$WB_REF"
  fetch_profile "$WB_PROFILE_SRC" "$base/profile"

  if [ ${#missing[@]} -gt 0 ]; then
    local todo
    todo=$(printf '%s, then ' "${missing[@]}")
    say "Dry run: would ${todo%, then } first; stopping before the plan"
    return 0
  fi

  local args=(apply --profile "$WB_PROFILE_PATH" --node-manager-found "$WB_NM" --node-default "$WB_NODE_MAJOR")
  [ -z "$WB_YES" ] || args+=(--yes)
  [ -z "$WB_DRY" ] || args+=(--dry-run)
  say "Handing over to workbench-profile apply"
  run_node "$WB_REPO/plugins/workbench/bin/workbench-profile" "${args[@]}" || rc=$?
  [ "$rc" -eq 0 ] || say "workbench-profile stopped with exit code $rc"
  return "$rc"
}

[ "${WB_BOOTSTRAP_LIB:-}" = 1 ] && return 0
main "$@" </dev/null # stdin is never read: under `curl | bash` it is the script; prompts use the terminal
