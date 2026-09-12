#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
INSTALL_PREFIX="${PI_WORK_PREFIX:-${HOME}/.local}"
PI_EXECUTABLE="${PI_WORK_PI_EXECUTABLE:-pi}"
PI_AGENT_DIRECTORY="${PI_CODING_AGENT_DIR:-}"
CONFIG_PATH="${PI_WORK_CONFIG:-${HOME}/.config/pi-work/config.yaml}"
STATE_DIRECTORY="${PI_WORK_STATE_DIR:-${HOME}/.local/state/pi-work}"
DATA_DIRECTORY="${PI_WORK_DATA_DIR:-${HOME}/.local/share/pi-work}"
CACHE_DIRECTORY="${PI_WORK_CACHE_DIR:-${HOME}/.cache/pi-work}"
PURGE_DATA=0
CONFIRMED=0
RESTORE_PI_PROFILE=0

usage() {
  printf '%s\n' "Usage: ./scripts/uninstall.sh [--pi /path/to/pi] [--pi-home DIR] [--pi-agent-dir DIR] [--prefix DIR] [--config FILE] [--purge-data] [--restore-pi-profile] [--yes]"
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
    --purge-data) PURGE_DATA=1; shift ;;
    --restore-pi-profile) RESTORE_PI_PROFILE=1; shift ;;
    --yes) CONFIRMED=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

INSTALL_PREFIX="$(realpath -m -- "$INSTALL_PREFIX")"
CONFIG_PATH="$(realpath -m -- "$CONFIG_PATH")"
STATE_DIRECTORY="$(realpath -m -- "$STATE_DIRECTORY")"
DATA_DIRECTORY="$(realpath -m -- "$DATA_DIRECTORY")"
CACHE_DIRECTORY="$(realpath -m -- "$CACHE_DIRECTORY")"
if [[ -n "$PI_AGENT_DIRECTORY" ]]; then PI_AGENT_DIRECTORY="$(realpath -m -- "$PI_AGENT_DIRECTORY")"; fi
if [[ "$PI_EXECUTABLE" == */* ]]; then PI_EXECUTABLE="$(realpath -m -- "$PI_EXECUTABLE")"; fi

RECEIPT_DIRECTORY="$STATE_DIRECTORY/install"
PACKAGE_ROOT="$INSTALL_PREFIX/lib/node_modules/pi-workbench"
if [[ -s "$RECEIPT_DIRECTORY/package-source.txt" ]]; then PACKAGE_ROOT="$(<"$RECEIPT_DIRECTORY/package-source.txt")"; fi
SETTINGS_PATH="${PI_AGENT_DIRECTORY:-${HOME}/.pi/agent}/settings.json"
if [[ -s "$RECEIPT_DIRECTORY/settings-path.txt" ]]; then SETTINGS_PATH="$(<"$RECEIPT_DIRECTORY/settings-path.txt")"; fi
PI_PROFILE_DIRECTORY="$(dirname -- "$SETTINGS_PATH")"

if ((RESTORE_PI_PROFILE && !CONFIRMED)); then
  printf '%s\n' "--restore-pi-profile removes paths created in the Pi profile after installation and requires --yes" >&2
  exit 2
fi

if [[ -x "$INSTALL_PREFIX/bin/pi-work" && -e "$STATE_DIRECTORY/service.json" ]]; then
  PI_WORK_CONFIG="$CONFIG_PATH" "$INSTALL_PREFIX/bin/pi-work" stop
fi

SAFE_RESTORE=0
if [[ -e "$SETTINGS_PATH" && -s "$RECEIPT_DIRECTORY/settings-after.sha256" ]]; then
  CURRENT_HASH="$(sha256sum -- "$SETTINGS_PATH" | cut -d' ' -f1)"
  EXPECTED_HASH="$(<"$RECEIPT_DIRECTORY/settings-after.sha256")"
  if [[ "$CURRENT_HASH" == "$EXPECTED_HASH" ]]; then SAFE_RESTORE=1; fi
fi

if [[ -e "$PACKAGE_ROOT" ]]; then
  if [[ -n "$PI_AGENT_DIRECTORY" ]]; then PI_CODING_AGENT_DIR="$PI_AGENT_DIRECTORY" "$PI_EXECUTABLE" remove "$PACKAGE_ROOT"
  else "$PI_EXECUTABLE" remove "$PACKAGE_ROOT"; fi
fi

if ((RESTORE_PI_PROFILE)); then
  if [[ "$(<"$RECEIPT_DIRECTORY/settings-before-existed.txt")" == "yes" ]]; then
    mkdir -p -- "$(dirname -- "$SETTINGS_PATH")"
    cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$SETTINGS_PATH"
  else
    rm -f -- "$SETTINGS_PATH"
  fi
  node "$SCRIPT_DIR/pi-profile.mjs" remove-extras "$PI_PROFILE_DIRECTORY" "$RECEIPT_DIRECTORY/pi-profile-before.json"
  SAFE_RESTORE=1
elif ((SAFE_RESTORE)); then
  if [[ "$(<"$RECEIPT_DIRECTORY/settings-before-existed.txt")" == "yes" ]]; then
    cp -p -- "$RECEIPT_DIRECTORY/settings.before" "$SETTINGS_PATH"
  else
    rm -f -- "$SETTINGS_PATH"
  fi
fi

npm uninstall --global --prefix "$INSTALL_PREFIX" pi-workbench >/dev/null 2>&1 || true

if ((PURGE_DATA)); then
  ((CONFIRMED)) || { printf '%s\n' "--purge-data requires --yes" >&2; exit 2; }
  for target in "$DATA_DIRECTORY" "$STATE_DIRECTORY" "$CACHE_DIRECTORY"; do
    case "$target" in
      ""|/|"$HOME") printf 'Refusing unsafe purge target: %s\n' "$target" >&2; exit 2 ;;
    esac
    rm -rf -- "$target"
  done
  printf '%s\n' "Removed Pi Workbench data, state, and cache from the three exact configured paths."
else
  rm -f -- "$RECEIPT_DIRECTORY/settings.before" "$RECEIPT_DIRECTORY/settings-before-existed.txt" "$RECEIPT_DIRECTORY/settings-before.sha256" "$RECEIPT_DIRECTORY/settings-after.sha256" "$RECEIPT_DIRECTORY/settings-path.txt" "$RECEIPT_DIRECTORY/package-source.txt" "$RECEIPT_DIRECTORY/prefix.txt" "$RECEIPT_DIRECTORY/pi-profile-before.json"
  rmdir -- "$RECEIPT_DIRECTORY" 2>/dev/null || true
  printf 'Pi Workbench package removed. Preserved:\n  %s\n  %s\n  %s\n  %s\n' "$CONFIG_PATH" "$DATA_DIRECTORY" "$STATE_DIRECTORY" "$CACHE_DIRECTORY"
fi

if ((RESTORE_PI_PROFILE)); then printf '%s\n' "Pi profile paths created after installation were removed; recorded settings were restored byte-for-byte.";
elif ((SAFE_RESTORE)); then printf '%s\n' "Pi settings were restored byte-for-byte to the recorded pre-install state.";
else printf '%s\n' "Pi settings changed after installation; official remove was used without overwriting concurrent changes."; fi
