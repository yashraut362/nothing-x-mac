#!/bin/sh
# Installs or updates Nothing X on a Mac.
#
#   curl -fsSL https://raw.githubusercontent.com/yashraut362/nothing-x-mac/main/install.sh | sh
#
# Options, added after `sh`:
#   -s -- --check       only say whether an update is available
#   -s -- --uninstall   remove the app and its data
set -eu

RELEASE=${NOTHINGX_RELEASE:-https://github.com/yashraut362/nothing-x-mac/releases/latest/download}
NAME="Nothing X Mac"
APP_ID=com.nothingxmac.app
MIN_MACOS=13

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
fetch() { curl -fsSL --retry 2 --connect-timeout 15 "$1" -o "$2"; }

find_app() {
  for dir in "/Applications" "$HOME/Applications"; do
    if [ -d "$dir/$NAME.app" ]; then printf '%s' "$dir/$NAME.app"; return; fi
  done
}

version_of() {
  /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null || true
}

# True when version $1 is newer than $2.
newer() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ]
}

# Lets the app close its Bluetooth channel, so the earbuds accept the next one.
quit_app() {
  pkill -x "$NAME" 2>/dev/null || return 0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    pgrep -x "$NAME" >/dev/null || return 0
    sleep 0.5
  done
  fail "$NAME is still running. Quit it and try again."
}

uninstall() {
  app=$(find_app)
  [ -n "$app" ] || { say "$NAME isn't installed."; return; }
  quit_app
  rm -rf "$app"
  for dir in "Application Support" Caches WebKit Logs; do
    rm -rf "${HOME:?}/Library/$dir/$APP_ID"
  done
  say "Removed $NAME."
}

main() {
  [ "$(uname -s)" = Darwin ] || fail "this is the Mac installer. On Windows, use install.ps1."
  action=${1:-install}
  case "$action" in
    install | --check) ;;
    --uninstall) uninstall; return ;;
    *) fail "unknown option $action. Use --check or --uninstall." ;;
  esac
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge "$MIN_MACOS" ] || fail "$NAME needs macOS $MIN_MACOS or later."

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' INT TERM

  # The checksum list also names the latest version.
  fetch "$RELEASE/SHA256SUMS.txt" "$work/sums" || fail "could not reach the download page. Check your connection and try again."
  line=$(grep -E '^[0-9a-f]{64}  Nothing-X-Mac-[0-9]+\.[0-9]+\.[0-9]+-universal\.zip$' "$work/sums" | head -n 1) || true
  [ -n "$line" ] || fail "the latest release has no Mac download yet."
  sum=${line%% *}
  file=${line##* }
  latest=${file#Nothing-X-Mac-}
  latest=${latest%-universal.zip}

  app=$(find_app)
  current=
  [ -z "$app" ] || current=$(version_of "$app")
  if [ -n "$current" ] && ! newer "$latest" "$current"; then
    say "$NAME $current is up to date."
    return
  fi
  if [ "$action" = --check ]; then
    if [ -n "$current" ]; then say "Update available: $current -> $latest"; else say "Not installed. Latest version: $latest"; fi
    return
  fi

  say "Downloading $NAME $latest..."
  fetch "$RELEASE/$file" "$work/app.zip" || fail "the download failed. Try again."
  [ "$(shasum -a 256 "$work/app.zip" | cut -d' ' -f1)" = "$sum" ] || fail "the download is damaged (checksum mismatch). Nothing was changed."
  ditto -x -k "$work/app.zip" "$work/new"
  new="$work/new/$NAME.app"
  codesign --verify --deep --strict "$new" 2>/dev/null || fail "the downloaded app is damaged. Nothing was changed."

  if [ -z "$app" ]; then
    if [ -w /Applications ]; then app="/Applications/$NAME.app"
    else mkdir -p "$HOME/Applications"; app="$HOME/Applications/$NAME.app"; fi
  fi
  [ -w "$(dirname "$app")" ] || fail "no permission to change $(dirname "$app"). Run this from an administrator account."

  quit_app
  [ ! -d "$app" ] || mv "$app" "$work/old.app"
  if ! ditto "$new" "$app"; then
    rm -rf "$app"
    [ ! -d "$work/old.app" ] || mv "$work/old.app" "$app"
    fail "could not copy the app. The previous version was kept."
  fi
  [ -n "${NOTHINGX_NO_OPEN:-}" ] || open "$app"

  if [ -n "$current" ]; then say "Updated $NAME from $current to $latest."; else say "Installed $NAME $latest."; fi
  say "Allow Bluetooth if macOS asks."
}

main "$@"
