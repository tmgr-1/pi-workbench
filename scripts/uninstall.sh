#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PROJECT_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
DEFAULT_PREFIX="${HOME}/.local"
NODE_MODULES_DIRECTORY="$(dirname -- "$PROJECT_ROOT")"
LIBRARY_DIRECTORY="$(dirname -- "$NODE_MODULES_DIRECTORY")"
if [[ "$(basename -- "$PROJECT_ROOT")" == "pi-workbench" && "$(basename -- "$NODE_MODULES_DIRECTORY")" == "node_modules" && "$(basename -- "$LIBRARY_DIRECTORY")" == "lib" ]]; then
  DEFAULT_PREFIX="$(dirname -- "$LIBRARY_DIRECTORY")"
fi
INSTALL_PREFIX="${PI_WORK_PREFIX:-$DEFAULT_PREFIX}"
PI_EXECUTABLE="${PI_WORK_PI_EXECUTABLE:-}"
PI_AGENT_DIRECTORY="${PI_CODING_AGENT_DIR:-}"
CONFIG_PATH="${PI_WORK_CONFIG:-${HOME}/.config/pi-work/config.yaml}"
PURGE_DATA=0
CONFIRMED=0
RESTORE_PI_PROFILE=0
STOP_PROCESS=0
STOP_SERVICE=0
PREFIX_EXPLICIT=0

usage() {
  printf '%s\n' "Usage: pi-work uninstall [--config FILE] [--purge-data] [--restore-pi-profile] [--stop-service] [--stop-process] [--yes]"
  printf '%s\n' "Running services require interactive safe-stop approval or --stop-service. --stop-process also authorizes stopping managed processes and their services. --yes alone never authorizes a stop."
  printf '%s\n' "The script form remains available for recovery and accepts --pi, --pi-home, --pi-agent-dir, and --prefix overrides."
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
    --prefix) INSTALL_PREFIX="$2"; PREFIX_EXPLICIT=1; shift 2 ;;
    --config) CONFIG_PATH="$2"; shift 2 ;;
    --purge-data) PURGE_DATA=1; shift ;;
    --restore-pi-profile) RESTORE_PI_PROFILE=1; shift ;;
    --stop-process) STOP_PROCESS=1; shift ;;
    --stop-service) STOP_SERVICE=1; shift ;;
    --yes) CONFIRMED=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

INSTALL_PREFIX="$(realpath -m -- "$INSTALL_PREFIX")"
CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"
if [[ -n "$PI_AGENT_DIRECTORY" ]]; then PI_AGENT_DIRECTORY="$(realpath -m -- "$PI_AGENT_DIRECTORY")"; fi

CONFIGURED_PATHS="$(PI_WORK_CONFIG="$CONFIG_PATH" node "$SCRIPT_DIR/config-paths.mjs" "$CONFIG_PATH")"
mapfile -t PATH_VALUES <<< "$CONFIGURED_PATHS"
[[ "${#PATH_VALUES[@]}" == 5 ]] || { printf '%s\n' "Could not resolve Pi Workbench configuration paths" >&2; exit 1; }
DATA_DIRECTORY="${PATH_VALUES[0]}"
STATE_DIRECTORY="${PATH_VALUES[1]}"
CACHE_DIRECTORY="${PATH_VALUES[2]}"

RECEIPT_DIRECTORY="$STATE_DIRECTORY/install"
if [[ -s "$RECEIPT_DIRECTORY/prefix.txt" ]]; then
  RECORDED_PREFIX="$(realpath -m -- "$(<"$RECEIPT_DIRECTORY/prefix.txt")")"
  if ((PREFIX_EXPLICIT)) && [[ "$INSTALL_PREFIX" != "$RECORDED_PREFIX" ]]; then printf '%s\n' "Explicit prefix differs from this configuration's install receipt; refusing to remove another installation" >&2; exit 2; fi
  INSTALL_PREFIX="$RECORDED_PREFIX"
fi
if [[ -d "$INSTALL_PREFIX/.pi-workbench-installing" && "${PI_WORK_INSTALL_CONTROL:-}" != "1" ]]; then printf '%s\n' "Installation is in progress at this prefix; refusing concurrent uninstall" >&2; exit 1; fi
PACKAGE_ROOT="$INSTALL_PREFIX/lib/node_modules/pi-workbench"
if [[ -s "$RECEIPT_DIRECTORY/package-source.txt" ]]; then PACKAGE_ROOT="$(realpath -m -- "$(<"$RECEIPT_DIRECTORY/package-source.txt")")"; fi
[[ "$PACKAGE_ROOT" == "$INSTALL_PREFIX/lib/node_modules/pi-workbench" ]] || { printf 'Refusing inconsistent recorded package path: %s\n' "$PACKAGE_ROOT" >&2; exit 2; }
SETTINGS_PATH="${PI_AGENT_DIRECTORY:-${HOME}/.pi/agent}/settings.json"
if [[ -s "$RECEIPT_DIRECTORY/settings-path.txt" ]]; then SETTINGS_PATH="$(<"$RECEIPT_DIRECTORY/settings-path.txt")"; fi
PI_PROFILE_DIRECTORY="$(dirname -- "$SETTINGS_PATH")"
if [[ -z "$PI_EXECUTABLE" && -s "$RECEIPT_DIRECTORY/pi-executable.txt" ]]; then PI_EXECUTABLE="$(<"$RECEIPT_DIRECTORY/pi-executable.txt")"; fi
PI_DISCOVERY="$(node "$SCRIPT_DIR/pi-discovery.mjs" --lines "$PI_EXECUTABLE" "$PI_PROFILE_DIRECTORY")"
mapfile -t PI_VALUES <<< "$PI_DISCOVERY"
[[ "${#PI_VALUES[@]}" == 5 ]] || { printf '%s\n' "Could not resolve Pi installation" >&2; exit 1; }
PI_EXECUTABLE="${PI_VALUES[0]}"
PI_AGENT_DIRECTORY="${PI_VALUES[4]}"
printf 'Using Pi executable: %s\nUsing Pi agent profile: %s\n' "$PI_EXECUTABLE" "$PI_AGENT_DIRECTORY"

if ((RESTORE_PI_PROFILE && !CONFIRMED)); then
  printf '%s\n' "--restore-pi-profile removes paths created in the Pi profile after installation and requires --yes" >&2
  exit 2
fi
if ((RESTORE_PI_PROFILE)); then
  RESTORE_PROFILE="$RECEIPT_DIRECTORY/pi-profile-before.json"
  RESTORE_SETTINGS="$RECEIPT_DIRECTORY/settings.before"
  RESTORE_EXISTED="$RECEIPT_DIRECTORY/settings-before-existed.txt"
  if [[ -f "$RECEIPT_DIRECTORY/pi-profile-initial.json" ]]; then
    RESTORE_PROFILE="$RECEIPT_DIRECTORY/pi-profile-initial.json"
    RESTORE_SETTINGS="$RECEIPT_DIRECTORY/settings.initial"
    RESTORE_EXISTED="$RECEIPT_DIRECTORY/settings-initial-existed.txt"
  fi
  [[ -f "$RESTORE_PROFILE" && -f "$RESTORE_EXISTED" ]] || { printf '%s\n' "Pi profile restoration receipt is missing; refusing to stop services or remove packages" >&2; exit 2; }
  RESTORE_SETTINGS_EXISTED="$(<"$RESTORE_EXISTED")"
  [[ "$RESTORE_SETTINGS_EXISTED" == "no" || "$RESTORE_SETTINGS_EXISTED" == "yes" && -f "$RESTORE_SETTINGS" ]] || { printf '%s\n' "Pi settings restoration receipt is invalid; uninstall refused" >&2; exit 2; }
  node "$SCRIPT_DIR/pi-profile.mjs" validate "$PI_PROFILE_DIRECTORY" "$RESTORE_PROFILE"
fi

if ((PURGE_DATA)); then
  ((CONFIRMED)) || { printf '%s\n' "--purge-data requires --yes" >&2; exit 2; }
  node "$SCRIPT_DIR/owned-path.mjs" verify data "$DATA_DIRECTORY" >/dev/null || { printf 'Refusing unowned purge target: %s\n' "$DATA_DIRECTORY" >&2; exit 2; }
  node "$SCRIPT_DIR/owned-path.mjs" verify state "$STATE_DIRECTORY" >/dev/null || { printf 'Refusing unowned purge target: %s\n' "$STATE_DIRECTORY" >&2; exit 2; }
  node "$SCRIPT_DIR/owned-path.mjs" verify cache "$CACHE_DIRECTORY" >/dev/null || { printf 'Refusing unowned purge target: %s\n' "$CACHE_DIRECTORY" >&2; exit 2; }
fi
CACHE_OWNED=0
if node "$SCRIPT_DIR/owned-path.mjs" verify cache "$CACHE_DIRECTORY" >/dev/null 2>&1; then CACHE_OWNED=1; fi

UNINSTALL_BARRIER=""
cleanup() {
  local exit_code=$?
  trap - EXIT
  if [[ -n "$UNINSTALL_BARRIER" ]]; then rm -rf -- "$UNINSTALL_BARRIER"; fi
  exit "$exit_code"
}
if [[ -d "$PACKAGE_ROOT" ]]; then
  UNINSTALL_BARRIER="$PACKAGE_ROOT/.pi-workbench-uninstalling"
  mkdir -- "$UNINSTALL_BARRIER" || { printf '%s\n' "Another uninstall is already in progress" >&2; exit 1; }
  trap cleanup EXIT
  node "$SCRIPT_DIR/package-bin.mjs" check "$INSTALL_PREFIX"
  PREFLIGHT_ARGUMENTS=("$PACKAGE_ROOT" "$PPID")
  if ((STOP_SERVICE)); then PREFLIGHT_ARGUMENTS+=(--stop-service); fi
  if ((STOP_PROCESS)); then PREFLIGHT_ARGUMENTS+=(--stop-process); fi
  node "$SCRIPT_DIR/uninstall-preflight.mjs" "${PREFLIGHT_ARGUMENTS[@]}"
fi

if [[ -d "$PACKAGE_ROOT" ]]; then
  node "$SCRIPT_DIR/process-scan.mjs" wait-none "$PACKAGE_ROOT" - "$PPID" 5000
fi

if [[ -e "$DATA_DIRECTORY/process/active.json" ]]; then
  ACTIVE_PROCESS_ID="$(node -e 'const fs=require("node:fs");const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(p.jobId||"")' "$DATA_DIRECTORY/process/active.json")"
  if [[ -n "$ACTIVE_PROCESS_ID" ]]; then
    printf 'Managed Process %s still occupies the slot. Start the service and stop it before uninstalling.\n' "$ACTIVE_PROCESS_ID" >&2
    exit 1
  fi
fi

SAFE_RESTORE=0
if [[ -e "$SETTINGS_PATH" && -s "$RECEIPT_DIRECTORY/settings-after.sha256" ]]; then
  CURRENT_HASH="$(sha256sum -- "$SETTINGS_PATH" | cut -d' ' -f1)"
  EXPECTED_HASH="$(<"$RECEIPT_DIRECTORY/settings-after.sha256")"
  if [[ "$CURRENT_HASH" == "$EXPECTED_HASH" ]]; then SAFE_RESTORE=1; fi
fi

if [[ -e "$PACKAGE_ROOT" ]]; then
  PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" remove "$PACKAGE_ROOT"
fi

if ((RESTORE_PI_PROFILE)); then
  if [[ "$RESTORE_SETTINGS_EXISTED" == "yes" ]]; then
    mkdir -p -- "$(dirname -- "$SETTINGS_PATH")"
    cp -p -- "$RESTORE_SETTINGS" "$SETTINGS_PATH"
  else
    rm -f -- "$SETTINGS_PATH"
  fi
  node "$SCRIPT_DIR/pi-profile.mjs" remove-extras "$PI_PROFILE_DIRECTORY" "$RESTORE_PROFILE"
  SAFE_RESTORE=1
elif ((SAFE_RESTORE)); then
  if [[ "$(<"$RECEIPT_DIRECTORY/settings-before-existed.txt")" == "yes" ]]; then
    cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$SETTINGS_PATH"
  else
    rm -f -- "$SETTINGS_PATH"
  fi
fi

node "$SCRIPT_DIR/remove-package.mjs" "$INSTALL_PREFIX"
[[ ! -e "$PACKAGE_ROOT" ]] || { printf 'npm did not remove the package directory: %s\n' "$PACKAGE_ROOT" >&2; exit 1; }

if ((PURGE_DATA)); then
  for target in "$DATA_DIRECTORY" "$STATE_DIRECTORY" "$CACHE_DIRECTORY"; do
    rm -rf -- "$target"
  done
  printf '%s\n' "Removed Pi Workbench data, state, and cache from the three exact configured paths."
else
  rm -f -- "$RECEIPT_DIRECTORY/settings.before" "$RECEIPT_DIRECTORY/settings-before-existed.txt" "$RECEIPT_DIRECTORY/settings-before.sha256" "$RECEIPT_DIRECTORY/settings-after.sha256" "$RECEIPT_DIRECTORY/settings-path.txt" "$RECEIPT_DIRECTORY/package-source.txt" "$RECEIPT_DIRECTORY/prefix.txt" "$RECEIPT_DIRECTORY/pi-profile-before.json" "$RECEIPT_DIRECTORY/pi-executable.txt" "$RECEIPT_DIRECTORY/pi-package-root.txt" "$RECEIPT_DIRECTORY/pi-agent-directory.txt"
  rm -f -- "$RECEIPT_DIRECTORY/settings.initial" "$RECEIPT_DIRECTORY/settings-initial-existed.txt" "$RECEIPT_DIRECTORY/pi-profile-initial.json"
  rmdir -- "$RECEIPT_DIRECTORY" 2>/dev/null || true
  if ((CACHE_OWNED)); then rm -rf -- "$CACHE_DIRECTORY"; fi
  printf 'Pi Workbench package removed. Preserved:\n  %s\n  %s\n  %s\n' "$CONFIG_PATH" "$DATA_DIRECTORY" "$STATE_DIRECTORY"
  if ((!CACHE_OWNED)); then printf 'Cache was not removed because its ownership marker was missing or invalid: %s\n' "$CACHE_DIRECTORY" >&2; fi
fi

if ((RESTORE_PI_PROFILE)); then printf '%s\n' "Pi profile paths created after installation were removed; recorded settings were restored byte-for-byte.";
elif ((SAFE_RESTORE)); then printf '%s\n' "Pi settings were restored byte-for-byte to the recorded pre-install state.";
else printf '%s\n' "Pi settings changed after installation; official remove was used without overwriting concurrent changes."; fi
