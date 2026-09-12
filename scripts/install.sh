#!/usr/bin/env bash
set -euo pipefail
unset NODE_TEST_CONTEXT || true

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
INSTALL_PREFIX="${PI_WORK_PREFIX:-${HOME}/.local}"
PI_EXECUTABLE="${PI_WORK_PI_EXECUTABLE:-pi}"
PI_AGENT_DIRECTORY="${PI_CODING_AGENT_DIR:-}"
CONFIG_PATH="${PI_WORK_CONFIG:-${HOME}/.config/pi-work/config.yaml}"
RUN_CHECKS=1
TEMP_DIRECTORY=""
PACKAGE_INSTALLED=0
PI_PACKAGE_ATTEMPTED=0

usage() {
  printf '%s\n' "Usage: ./scripts/install.sh [--pi /path/to/pi] [--pi-home DIR] [--pi-agent-dir DIR] [--prefix DIR] [--config FILE] [--skip-checks]"
}

while (($#)); do
  case "$1" in
    --pi) PI_EXECUTABLE="$2"; shift 2 ;;
    --pi-home)
      if [[ -x "$2/bin/pi" ]]; then PI_EXECUTABLE="$2/bin/pi";
      elif [[ -x "$2" && ! -d "$2" ]]; then PI_EXECUTABLE="$2";
      else printf 'No executable Pi found beneath: %s\n' "$2" >&2; exit 2; fi
      shift 2 ;;
    --pi-agent-dir) PI_AGENT_DIRECTORY="$2"; shift 2 ;;
    --prefix) INSTALL_PREFIX="$2"; shift 2 ;;
    --config) CONFIG_PATH="$2"; shift 2 ;;
    --skip-checks) RUN_CHECKS=0; shift ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

for value in "$INSTALL_PREFIX" "$CONFIG_PATH" "$PI_AGENT_DIRECTORY"; do
  if [[ "$value" == *$'\n'* ]]; then printf '%s\n' "Paths containing newlines are not supported" >&2; exit 2; fi
done

INSTALL_PREFIX="$(realpath -m -- "$INSTALL_PREFIX")"
CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"
if [[ -n "$PI_AGENT_DIRECTORY" ]]; then PI_AGENT_DIRECTORY="$(realpath -m -- "$PI_AGENT_DIRECTORY")"; fi
if [[ "$PI_EXECUTABLE" == */* ]]; then PI_EXECUTABLE="$(realpath -m -- "$PI_EXECUTABLE")"; fi

command -v node >/dev/null || { printf '%s\n' "Node is required" >&2; exit 1; }
command -v npm >/dev/null || { printf '%s\n' "npm is required" >&2; exit 1; }
command -v bwrap >/dev/null || { printf '%s\n' "bubblewrap (bwrap) is required" >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" == "24" ]] || { printf 'Node 24 is required; found %s\n' "$(node --version)" >&2; exit 1; }
PI_VERSION="$($PI_EXECUTABLE --version)"
[[ "$PI_VERSION" == "0.85.1" ]] || { printf 'Pi 0.85.1 is required; found %s\n' "$PI_VERSION" >&2; exit 1; }
[[ ! -e "$INSTALL_PREFIX/lib/node_modules/pi-workbench" ]] || { printf '%s\n' "Pi Workbench is already installed at this prefix; uninstall it first" >&2; exit 1; }

CONFIGURED_PATHS="$(PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" node "$SCRIPT_DIR/config-paths.mjs" "$CONFIG_PATH")"
mapfile -t PATH_VALUES <<< "$CONFIGURED_PATHS"
[[ "${#PATH_VALUES[@]}" == 5 ]] || { printf '%s\n' "Could not resolve Pi Workbench configuration paths" >&2; exit 1; }
DATA_DIRECTORY="${PATH_VALUES[0]}"
STATE_DIRECTORY="${PATH_VALUES[1]}"
CACHE_DIRECTORY="${PATH_VALUES[2]}"
for value in "$DATA_DIRECTORY" "$STATE_DIRECTORY" "$CACHE_DIRECTORY"; do
  if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then printf '%s\n' "Configured paths containing control characters are not supported" >&2; exit 2; fi
done
node "$SCRIPT_DIR/owned-path.mjs" claim state "$STATE_DIRECTORY" >/dev/null
mkdir -p -- "$STATE_DIRECTORY/install" "$(dirname -- "$CONFIG_PATH")"
chmod 700 -- "$STATE_DIRECTORY" "$STATE_DIRECTORY/install" "$(dirname -- "$CONFIG_PATH")"
RECEIPT_DIRECTORY="$STATE_DIRECTORY/install"
SETTINGS_PATH="${PI_AGENT_DIRECTORY:-${HOME}/.pi/agent}/settings.json"
PI_PROFILE_DIRECTORY="$(dirname -- "$SETTINGS_PATH")"
printf '%s\n' "$SETTINGS_PATH" > "$RECEIPT_DIRECTORY/settings-path.txt"
node "$SCRIPT_DIR/pi-profile.mjs" capture "$PI_PROFILE_DIRECTORY" "$RECEIPT_DIRECTORY/pi-profile-before.json"
if [[ -e "$SETTINGS_PATH" ]]; then
  cp -p -- "$SETTINGS_PATH" "$RECEIPT_DIRECTORY/settings.before"
  printf '%s\n' "yes" > "$RECEIPT_DIRECTORY/settings-before-existed.txt"
  sha256sum -- "$SETTINGS_PATH" | cut -d' ' -f1 > "$RECEIPT_DIRECTORY/settings-before.sha256"
else
  printf '%s\n' "no" > "$RECEIPT_DIRECTORY/settings-before-existed.txt"
  : > "$RECEIPT_DIRECTORY/settings-before.sha256"
fi

TEMP_DIRECTORY="$(mktemp -d)"
cleanup() {
  local exit_code=$?
  if [[ -n "$TEMP_DIRECTORY" && -d "$TEMP_DIRECTORY" ]]; then rm -rf -- "$TEMP_DIRECTORY"; fi
  if ((exit_code != 0)); then
    printf '%s\n' "Installation failed; attempting scoped rollback" >&2
    if ((PI_PACKAGE_ATTEMPTED)); then
      if [[ -n "$PI_AGENT_DIRECTORY" ]]; then PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" remove "$PACKAGE_ROOT" >/dev/null 2>&1 || true
      else "$PI_EXECUTABLE" remove "$PACKAGE_ROOT" >/dev/null 2>&1 || true; fi
      if [[ "$(<"$RECEIPT_DIRECTORY/settings-before-existed.txt")" == "yes" ]]; then
        mkdir -p -- "$(dirname -- "$SETTINGS_PATH")"
        cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$SETTINGS_PATH"
      else
        rm -f -- "$SETTINGS_PATH"
      fi
      node "$SCRIPT_DIR/pi-profile.mjs" remove-extras "$PI_PROFILE_DIRECTORY" "$RECEIPT_DIRECTORY/pi-profile-before.json" >/dev/null 2>&1 || true
    fi
    if ((PACKAGE_INSTALLED)); then npm uninstall --global --prefix "$INSTALL_PREFIX" pi-workbench >/dev/null 2>&1 || true; fi
  fi
  exit "$exit_code"
}
trap cleanup EXIT

cd -- "$PROJECT_ROOT"
npm ci --ignore-scripts --no-audit --no-fund
if ((RUN_CHECKS)); then npm run check; else npm run build; fi
TARBALL_NAME="$(npm pack --silent --pack-destination "$TEMP_DIRECTORY")"
TARBALL_PATH="$TEMP_DIRECTORY/$TARBALL_NAME"
npm install --global --prefix "$INSTALL_PREFIX" --ignore-scripts --no-audit --no-fund "$TARBALL_PATH"
PACKAGE_INSTALLED=1
PACKAGE_ROOT="$INSTALL_PREFIX/lib/node_modules/pi-workbench"
[[ -d "$PACKAGE_ROOT" ]] || { printf '%s\n' "Installed package directory was not created" >&2; exit 1; }
printf '%s\n' "$PACKAGE_ROOT" > "$RECEIPT_DIRECTORY/package-source.txt"
printf '%s\n' "$INSTALL_PREFIX" > "$RECEIPT_DIRECTORY/prefix.txt"

if [[ -n "$PI_AGENT_DIRECTORY" ]]; then
  mkdir -p -- "$PI_AGENT_DIRECTORY"
  PI_PACKAGE_ATTEMPTED=1
  PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" install "$PACKAGE_ROOT"
else
  PI_PACKAGE_ATTEMPTED=1
  "$PI_EXECUTABLE" install "$PACKAGE_ROOT"
fi
if [[ -e "$SETTINGS_PATH" ]]; then sha256sum -- "$SETTINGS_PATH" | cut -d' ' -f1 > "$RECEIPT_DIRECTORY/settings-after.sha256"; else : > "$RECEIPT_DIRECTORY/settings-after.sha256"; fi

if [[ ! -e "$CONFIG_PATH" ]]; then
  cp -- "$PACKAGE_ROOT/config/default.yaml" "$CONFIG_PATH"
  if [[ "$PI_EXECUTABLE" == */* ]]; then
    node -e 'const fs=require("node:fs");const p=process.argv[1],v=JSON.stringify(process.argv[2]);fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace(/^  executable: pi$/m,`  executable: ${v}`));' "$CONFIG_PATH" "$PI_EXECUTABLE"
  fi
  chmod 600 -- "$CONFIG_PATH"
fi
PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" "$INSTALL_PREFIX/bin/pi-work" init
PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" "$INSTALL_PREFIX/bin/pi-work" doctor

trap - EXIT
rm -rf -- "$TEMP_DIRECTORY"
printf '\nInstalled Pi Workbench 0.3.0\n'
printf '  CLI:      %s/bin/pi-work\n' "$INSTALL_PREFIX"
printf '  Package:  %s\n' "$PACKAGE_ROOT"
printf '  Config:   %s\n' "$CONFIG_PATH"
printf '  Start:    PI_WORK_CONFIG=%q %q/bin/pi-work serve\n' "$CONFIG_PATH" "$INSTALL_PREFIX"
printf '  Uninstall: %q/scripts/uninstall.sh --pi %q --prefix %q\n' "$PROJECT_ROOT" "$PI_EXECUTABLE" "$INSTALL_PREFIX"
case ":${PATH}:" in *":$INSTALL_PREFIX/bin:"*) ;; *) printf '  PATH note: add %s/bin to PATH.\n' "$INSTALL_PREFIX" ;; esac
