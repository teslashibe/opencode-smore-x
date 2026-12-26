#!/bin/sh
# Link a checkout into the OpenCode Desktop plugin directory.
set -eu
src=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)/gui
config=${OPENCODE_CONFIG_DIR:-"$HOME/.config/opencode"}
dir="$config/plugins"
target="$dir/smore-outreach"
[ -f "$src/plugin.toml" ] || { echo "Missing gui/plugin.toml" >&2; exit 1; }
case "${1:-install}" in
  --uninstall)
    if [ -L "$target" ] && [ "$(readlink "$target")" = "$src" ]; then
      unlink "$target"
      echo "Removed the X Outreach link. Your drafts are unchanged."
    else
      echo "No link to this checkout found. Nothing changed." >&2
      exit 1
    fi
    ;;
  install)
    if [ -L "$target" ] && [ "$(readlink "$target")" = "$src" ]; then
      echo "X Outreach is already linked. Restart OpenCode Desktop to load updates."
      exit 0
    fi
    if [ -e "$target" ] || [ -L "$target" ]; then
      printf 'An existing plugin is installed at %s. Nothing changed.\n' "$target" >&2
      exit 1
    fi
    mkdir -p "$dir"
    ln -s "$src" "$target"
    echo "Linked X Outreach. Keep this folder, restart OpenCode Desktop and review its permissions."
    ;;
  *) echo "Usage: sh install.sh [--uninstall]" >&2; exit 2 ;;
esac
