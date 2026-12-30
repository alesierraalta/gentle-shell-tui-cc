#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Usage: tools/smoke-cc-v1.sh [group ...]
       tools/smoke-cc-v1.sh --list
       tools/smoke-cc-v1.sh --help

Repeatable Command Center v1 smoke runner using existing node --test suites.
Runs inside an isolated temporary HOME with no real chats or credentials.

Groups:
  ui          Wide/narrow UI and terminal layout
  animations  Animations and close/select arrow regression (S1)
  perms       Permissions and image attachments
  diagram     Diagram edit and export
  remote      Cross-machine synthetic transport
  voice       Voice mocked and clipboard CLI plumbing
EOF
}

declare -a SMOKE_GROUPS=(ui animations perms diagram remote voice)

group_files() {
  case "$1" in
    ui)
      echo "tests/command-center/view.test.ts tests/command-center/panel.test.ts tests/command-center/hidden-defects.test.ts"
      ;;
    animations)
      echo "tests/command-center/live.test.ts tests/command-center/curves.test.ts tests/command-center/map-arrivals.test.ts tests/command-center/close-activity.test.ts tests/command-center/closing.test.ts"
      ;;
    perms)
      echo "tests/command-center/t41a-permissions.test.ts tests/command-center/permission-words.test.ts tests/command-center/images.test.ts tests/command-center/new-session-images.test.ts tests/attach/images.test.ts tests/attach/stage-image.test.ts"
      ;;
    diagram)
      echo "tests/diagram/editor.test.ts tests/diagram/export.test.ts"
      ;;
    remote)
      echo "tests/command-center/machines.test.ts tests/remote/machines.test.ts tests/remote/serve.test.ts"
      ;;
    voice)
      echo "tests/command-center/voice.test.ts tests/command-center/voice-extension.test.ts tests/attach/clipboard.test.ts"
      ;;
    *)
      return 1
      ;;
  esac
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ "${1:-}" == "--list" ]]; then
  for g in "${SMOKE_GROUPS[@]}"; do
    printf '%-12s %s\n' "$g" "$(group_files "$g")"
  done
  exit 0
fi

SELECTED=()
if [[ $# -eq 0 ]]; then
  SELECTED=("${SMOKE_GROUPS[@]}")
else
  for arg in "$@"; do
    if ! group_files "$arg" >/dev/null 2>&1; then
      echo "Error: unknown smoke group '$arg'. Use --list to see valid groups." >&2
      exit 2
    fi
    SELECTED+=("$arg")
  done
fi

ISO_HOME="$(mktemp -d "${TMPDIR:-/tmp}/cc-v1-smoke-XXXXXX")"
cleanup() {
  rm -rf "$ISO_HOME"
}
trap cleanup EXIT

echo "Command Center v1 Smoke"
echo "  root: $ROOT_DIR"
echo "  node: $(node -v)"
echo "  home: $ISO_HOME (isolated, deleted on exit)"
echo

FAILED=()
for g in "${SELECTED[@]}"; do
  # shellcheck disable=SC2207
  files=($(group_files "$g"))
  echo "==> [$g] node --test ${files[*]}"
  if HOME="$ISO_HOME" XDG_CONFIG_HOME="$ISO_HOME/.config" XDG_DATA_HOME="$ISO_HOME/.local/share" XDG_CACHE_HOME="$ISO_HOME/.cache" node --test "${files[@]}"; then
    echo "==> [$g] PASS"
  else
    echo "==> [$g] FAIL"
    FAILED+=("$g")
  fi
  echo
done

if [[ ${#FAILED[@]} -gt 0 ]]; then
  echo "Smoke result: FAIL (${FAILED[*]})" >&2
  exit 1
fi

echo "Smoke result: PASS (${#SELECTED[@]}/${#SELECTED[@]} groups)"
