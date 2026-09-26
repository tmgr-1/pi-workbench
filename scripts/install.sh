#!/usr/bin/env bash
set -euo pipefail
unset NODE_TEST_CONTEXT || true

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
INSTALL_PREFIX="${PI_WORK_PREFIX:-}"
PI_EXECUTABLE="${PI_WORK_PI_EXECUTABLE:-}"
PI_AGENT_DIRECTORY="${PI_CODING_AGENT_DIR:-}"
CONFIG_PATH="${PI_WORK_CONFIG:-${HOME}/.config/pi-work/config.yaml}"
RUN_CHECKS=1
TEMP_DIRECTORY=""
PACKAGE_INSTALLED=0
PI_PACKAGE_ATTEMPTED=0
CONFIG_BACKUP=""
REPLACE=0
STOP_SERVICE=0
STOP_PROCESS=0
INSTALL_BARRIER=""

usage() {
  printf '%s\n' "Usage: ./scripts/install.sh [--pi /path/to/pi] [--pi-home DIR] [--pi-agent-dir DIR] [--prefix DIR] [--config FILE] [--replace] [--stop-service] [--stop-process] [--skip-checks]"
  printf '%s\n' "Without Pi or prefix options, the installer discovers the active npm-installed Pi from PATH and installs beside it when that npm prefix is writable."
  printf '%s\n' "An existing installation must be uninstalled first. Confirm interactively or use --replace; the shared uninstaller preserves configuration and Goal/workspace data. Running services require separate safe-stop approval."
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
    --replace) REPLACE=1; shift ;;
    --stop-service) STOP_SERVICE=1; shift ;;
    --stop-process) STOP_PROCESS=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

for value in "$INSTALL_PREFIX" "$CONFIG_PATH" "$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE"; do
  if [[ "$value" == *$'\n'* ]]; then printf '%s\n' "Paths containing newlines are not supported" >&2; exit 2; fi
done

command -v node >/dev/null || { printf '%s\n' "Node is required" >&2; exit 1; }
command -v npm >/dev/null || { printf '%s\n' "npm is required" >&2; exit 1; }
command -v bwrap >/dev/null || { printf '%s\n' "bubblewrap (bwrap) is required" >&2; exit 1; }
PI_DISCOVERY="$(node "$SCRIPT_DIR/pi-discovery.mjs" --lines "$PI_EXECUTABLE" "$PI_AGENT_DIRECTORY")"
mapfile -t PI_VALUES <<< "$PI_DISCOVERY"
[[ "${#PI_VALUES[@]}" == 5 ]] || { printf '%s\n' "Could not resolve Pi installation" >&2; exit 1; }
PI_EXECUTABLE="${PI_VALUES[0]}"
PI_REAL_EXECUTABLE="${PI_VALUES[1]}"
PI_NPM_PACKAGE_ROOT="${PI_VALUES[2]}"
PI_NPM_PREFIX="${PI_VALUES[3]}"
PI_AGENT_DIRECTORY="${PI_VALUES[4]}"
if [[ -z "$INSTALL_PREFIX" ]]; then
  if [[ -n "$PI_NPM_PREFIX" && -w "$PI_NPM_PREFIX" ]]; then
    INSTALL_PREFIX="$PI_NPM_PREFIX"
  else
    INSTALL_PREFIX="${HOME}/.local"
    if [[ -n "$PI_NPM_PREFIX" ]]; then printf 'Pi npm prefix is not writable; using %s for Pi Workbench.\n' "$INSTALL_PREFIX"; fi
  fi
fi
INSTALL_PREFIX="$(realpath -m -- "$INSTALL_PREFIX")"
CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"
PI_AGENT_DIRECTORY="$(realpath -m -- "$PI_AGENT_DIRECTORY")"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" == "24" ]] || { printf 'Node 24 is required; found %s\n' "$(node --version)" >&2; exit 1; }
PI_VERSION="$("$PI_EXECUTABLE" --version)"
[[ "$PI_VERSION" == "0.85.1" ]] || { printf 'Pi 0.85.1 is required; found %s\n' "$PI_VERSION" >&2; exit 1; }
printf 'Detected Pi:\n  executable: %s\n  resolved:   %s\n  npm package: %s\n  agent profile: %s\n' "$PI_EXECUTABLE" "$PI_REAL_EXECUTABLE" "${PI_NPM_PACKAGE_ROOT:-not detected (standalone executable)}" "$PI_AGENT_DIRECTORY"
printf 'Pi Workbench npm prefix: %s\n' "$INSTALL_PREFIX"
if [[ -e "$INSTALL_PREFIX/lib/node_modules/pi-workbench" || -L "$INSTALL_PREFIX/bin/pi-work" ]]; then
  printf '%s\n' "Existing Pi Workbench detected. It must be uninstalled before installing this version; configuration, token, Goals, and workspaces will be preserved."
  if ((!REPLACE)); then
    if [[ -t 0 && -t 1 ]]; then
      read -r -p "Run the shared uninstaller, then install this version? [y/N] " REPLACE_ANSWER
      [[ "$REPLACE_ANSWER" =~ ^([yY]|[yY][eE][sS])$ ]] || { printf '%s\n' "Canceled; the existing installation was not changed."; exit 1; }
      REPLACE=1
    else
      printf '%s\n' "No interactive terminal. Run pi-work uninstall first, or rerun this installer with --replace. This does not authorize stopping active services." >&2
      exit 1
    fi
  fi
fi

mkdir -p -- "$INSTALL_PREFIX"
INSTALL_BARRIER="$INSTALL_PREFIX/.pi-workbench-installing"
mkdir -- "$INSTALL_BARRIER" || { printf '%s\n' "Another install is already in progress at this prefix" >&2; exit 1; }
preparation_cleanup() {
  local exit_code=$?
  trap - EXIT
  if [[ -n "$TEMP_DIRECTORY" && -d "$TEMP_DIRECTORY" ]]; then rm -rf -- "$TEMP_DIRECTORY"; fi
  rmdir -- "$INSTALL_BARRIER" 2>/dev/null || true
  exit "$exit_code"
}
trap preparation_cleanup EXIT
TEMP_DIRECTORY="$(mktemp -d)"
cd -- "$PROJECT_ROOT"
npm ci --ignore-scripts --no-audit --no-fund
if ((RUN_CHECKS)); then npm run check; else npm run build; fi
TARBALL_NAME="$(npm pack --silent --pack-destination "$TEMP_DIRECTORY")"
TARBALL_PATH="$TEMP_DIRECTORY/$TARBALL_NAME"
CONFIGURED_PATHS="$(PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" node "$SCRIPT_DIR/config-paths.mjs" "$CONFIG_PATH")"
mapfile -t PATH_VALUES <<< "$CONFIGURED_PATHS"
[[ "${#PATH_VALUES[@]}" == 5 ]] || { printf '%s\n' "Could not resolve Pi Workbench configuration paths" >&2; exit 1; }
DATA_DIRECTORY="${PATH_VALUES[0]}"
STATE_DIRECTORY="${PATH_VALUES[1]}"
CACHE_DIRECTORY="${PATH_VALUES[2]}"
for value in "$DATA_DIRECTORY" "$STATE_DIRECTORY" "$CACHE_DIRECTORY"; do
  if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then printf '%s\n' "Configured paths containing control characters are not supported" >&2; exit 2; fi
done
RECEIPT_DIRECTORY="$STATE_DIRECTORY/install"
# A replacement continues the original explicit-cleanup baseline. Rollback and
# ordinary settings restoration still use this installation's fresh baseline.
if ((REPLACE)) && [[ -s "$RECEIPT_DIRECTORY/settings-path.txt" && "$(<"$RECEIPT_DIRECTORY/settings-path.txt")" == "$PI_AGENT_DIRECTORY/settings.json" ]]; then
  BASELINE_PROFILE="$RECEIPT_DIRECTORY/pi-profile-before.json"
  BASELINE_SETTINGS="$RECEIPT_DIRECTORY/settings.before"
  BASELINE_EXISTED="$RECEIPT_DIRECTORY/settings-before-existed.txt"
  if [[ -f "$RECEIPT_DIRECTORY/pi-profile-initial.json" ]]; then
    BASELINE_PROFILE="$RECEIPT_DIRECTORY/pi-profile-initial.json"
    BASELINE_SETTINGS="$RECEIPT_DIRECTORY/settings.initial"
    BASELINE_EXISTED="$RECEIPT_DIRECTORY/settings-initial-existed.txt"
  fi
  if [[ -f "$BASELINE_PROFILE" && -f "$BASELINE_EXISTED" ]]; then
    mkdir -- "$TEMP_DIRECTORY/restore-baseline"
    cp -p -- "$BASELINE_PROFILE" "$TEMP_DIRECTORY/restore-baseline/pi-profile-initial.json"
    cp -p -- "$BASELINE_EXISTED" "$TEMP_DIRECTORY/restore-baseline/settings-initial-existed.txt"
    if [[ "$(<"$BASELINE_EXISTED")" == "yes" ]]; then cp -p -- "$BASELINE_SETTINGS" "$TEMP_DIRECTORY/restore-baseline/settings.initial"; fi
  fi
fi
if ((REPLACE)); then
  UNINSTALL_ARGUMENTS=(--prefix "$INSTALL_PREFIX" --config "$CONFIG_PATH" --pi "$PI_EXECUTABLE" --pi-agent-dir "$PI_AGENT_DIRECTORY")
  if ((STOP_SERVICE)); then UNINSTALL_ARGUMENTS+=(--stop-service); fi
  if ((STOP_PROCESS)); then UNINSTALL_ARGUMENTS+=(--stop-process); fi
  PI_WORK_INSTALL_CONTROL=1 /bin/bash "$SCRIPT_DIR/uninstall.sh" "${UNINSTALL_ARGUMENTS[@]}"
fi
node "$SCRIPT_DIR/package-bin.mjs" check "$INSTALL_PREFIX"
[[ ! -e "$INSTALL_PREFIX/lib/node_modules/pi-workbench" && ! -L "$INSTALL_PREFIX/lib/node_modules/pi-workbench" ]] || { printf '%s\n' "Previous installation was not completely removed; refusing to overwrite it" >&2; exit 1; }

node "$SCRIPT_DIR/owned-path.mjs" claim state "$STATE_DIRECTORY" >/dev/null
mkdir -p -- "$STATE_DIRECTORY/install" "$(dirname -- "$CONFIG_PATH")"
chmod 700 -- "$STATE_DIRECTORY" "$STATE_DIRECTORY/install" "$(dirname -- "$CONFIG_PATH")"
RECEIPT_DIRECTORY="$STATE_DIRECTORY/install"
SETTINGS_PATH="$PI_AGENT_DIRECTORY/settings.json"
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
if [[ -d "$TEMP_DIRECTORY/restore-baseline" ]]; then
  cp -p -- "$TEMP_DIRECTORY/restore-baseline/pi-profile-initial.json" "$RECEIPT_DIRECTORY/pi-profile-initial.json"
  cp -p -- "$TEMP_DIRECTORY/restore-baseline/settings-initial-existed.txt" "$RECEIPT_DIRECTORY/settings-initial-existed.txt"
  if [[ -f "$TEMP_DIRECTORY/restore-baseline/settings.initial" ]]; then cp -p -- "$TEMP_DIRECTORY/restore-baseline/settings.initial" "$RECEIPT_DIRECTORY/settings.initial"; fi
else
  cp -p -- "$RECEIPT_DIRECTORY/pi-profile-before.json" "$RECEIPT_DIRECTORY/pi-profile-initial.json"
  cp -p -- "$RECEIPT_DIRECTORY/settings-before-existed.txt" "$RECEIPT_DIRECTORY/settings-initial-existed.txt"
  if [[ -f "$RECEIPT_DIRECTORY/settings.before" ]]; then cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$RECEIPT_DIRECTORY/settings.initial"; fi
fi

cleanup() {
  local exit_code=$?
  if ((exit_code != 0)); then
    printf '%s\n' "Installation failed; attempting scoped rollback" >&2
    if [[ -n "$CONFIG_BACKUP" && -f "$CONFIG_BACKUP" ]]; then cp -p -- "$CONFIG_BACKUP" "$CONFIG_PATH" || printf 'Could not restore configuration backup: %s\n' "$CONFIG_BACKUP" >&2; fi
    if ((PI_PACKAGE_ATTEMPTED)); then
      PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" remove "$PACKAGE_ROOT" >/dev/null 2>&1 || true
      if [[ "$(<"$RECEIPT_DIRECTORY/settings-before-existed.txt")" == "yes" ]]; then
        mkdir -p -- "$(dirname -- "$SETTINGS_PATH")"
        cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$SETTINGS_PATH"
      else
        rm -f -- "$SETTINGS_PATH"
      fi
      node "$SCRIPT_DIR/pi-profile.mjs" remove-extras "$PI_PROFILE_DIRECTORY" "$RECEIPT_DIRECTORY/pi-profile-before.json" >/dev/null 2>&1 || true
    fi
    if ((PACKAGE_INSTALLED)); then node "$SCRIPT_DIR/remove-package.mjs" "$INSTALL_PREFIX" >/dev/null 2>&1 || true; fi
  fi
  if [[ -n "$TEMP_DIRECTORY" && -d "$TEMP_DIRECTORY" ]]; then rm -rf -- "$TEMP_DIRECTORY"; fi
  rmdir -- "$INSTALL_BARRIER" 2>/dev/null || true
  exit "$exit_code"
}
trap cleanup EXIT

npm install --global --prefix "$INSTALL_PREFIX" --ignore-scripts --no-audit --no-fund "$TARBALL_PATH"
PACKAGE_INSTALLED=1
PACKAGE_ROOT="$INSTALL_PREFIX/lib/node_modules/pi-workbench"
[[ -d "$PACKAGE_ROOT" ]] || { printf '%s\n' "Installed package directory was not created" >&2; exit 1; }
printf '%s\n' "$PACKAGE_ROOT" > "$RECEIPT_DIRECTORY/package-source.txt"
printf '%s\n' "$INSTALL_PREFIX" > "$RECEIPT_DIRECTORY/prefix.txt"
printf '%s\n' "$PI_EXECUTABLE" > "$RECEIPT_DIRECTORY/pi-executable.txt"
printf '%s\n' "$PI_NPM_PACKAGE_ROOT" > "$RECEIPT_DIRECTORY/pi-package-root.txt"
printf '%s\n' "$PI_AGENT_DIRECTORY" > "$RECEIPT_DIRECTORY/pi-agent-directory.txt"

mkdir -p -- "$PI_AGENT_DIRECTORY"
PI_PACKAGE_ATTEMPTED=1
PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" install "$PACKAGE_ROOT"
if [[ -e "$SETTINGS_PATH" ]]; then sha256sum -- "$SETTINGS_PATH" | cut -d' ' -f1 > "$RECEIPT_DIRECTORY/settings-after.sha256"; else : > "$RECEIPT_DIRECTORY/settings-after.sha256"; fi

if [[ ! -e "$CONFIG_PATH" ]]; then
  cp -- "$PACKAGE_ROOT/config/default.yaml" "$CONFIG_PATH"
  node -e 'const fs=require("node:fs");const p=process.argv[1],v=JSON.stringify(process.argv[2]);fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace(/^  executable: pi$/m,`  executable: ${v}`));' "$CONFIG_PATH" "$PI_EXECUTABLE"
  chmod 600 -- "$CONFIG_PATH"
else
  CONFIG_BACKUP="$TEMP_DIRECTORY/config-before-migration.yaml"
  cp -p -- "$CONFIG_PATH" "$CONFIG_BACKUP"
  node "$SCRIPT_DIR/migrate-token-defaults.mjs" "$CONFIG_PATH"
fi
PI_WORK_INSTALL_CONTROL=1 PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" "$INSTALL_PREFIX/bin/pi-work" init
PI_WORK_INSTALL_CONTROL=1 PI_WORK_CONFIG="$CONFIG_PATH" PI_WORK_PI_EXECUTABLE="$PI_EXECUTABLE" "$INSTALL_PREFIX/bin/pi-work" doctor

trap - EXIT
rm -rf -- "$TEMP_DIRECTORY"
rmdir -- "$INSTALL_BARRIER"
printf '\nInstalled Pi Workbench 0.3.1\n'
printf '  CLI:      %s/bin/pi-work\n' "$INSTALL_PREFIX"
printf '  Package:  %s\n' "$PACKAGE_ROOT"
printf '  Pi:       %s\n' "$PI_EXECUTABLE"
printf '  Pi data:  %s\n' "$PI_AGENT_DIRECTORY"
printf '  Config:   %s\n' "$CONFIG_PATH"
printf '  Start:    PI_WORK_CONFIG=%q %q/bin/pi-work serve\n' "$CONFIG_PATH" "$INSTALL_PREFIX"
printf '  Uninstall: %q/bin/pi-work uninstall\n' "$INSTALL_PREFIX"
case ":${PATH}:" in *":$INSTALL_PREFIX/bin:"*) ;; *) printf '  PATH note: add %s/bin to PATH.\n' "$INSTALL_PREFIX" ;; esac
