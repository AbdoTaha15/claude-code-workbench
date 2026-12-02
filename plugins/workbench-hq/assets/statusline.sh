#!/bin/sh
# workbench-hq status-line shim. Core setup copies this file to
# ~/.claude/workbench/statusline.sh, so it must not depend on where it lives.
# It finds the plugin through hq-root and hands stdin to the renderer.
# If anything is missing or fails (plugin removed, no node, a renderer error)
# it prints nothing and exits 0.
home="${WORKBENCH_HOME:-$HOME}"
root=""
[ -r "$home/.claude/workbench/hq-root" ] && IFS= read -r root < "$home/.claude/workbench/hq-root"
[ -n "$root" ] || exit 0
[ -f "$root/scripts/statusline.mjs" ] || exit 0
command -v node >/dev/null 2>&1 || exit 0
node "$root/scripts/statusline.mjs" 2>/dev/null || exit 0
