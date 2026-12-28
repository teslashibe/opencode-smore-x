#!/bin/sh
set -eu
src=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)/gui
config=${OPENCODE_CONFIG_DIR:-"$HOME/.config/opencode"}
dir="$config/plugins"
target="$dir/smore-x"
legacy="$dir/smore-outreach"
[ -f "$src/plugin.toml" ] || { echo "Missing gui/plugin.toml" >&2; exit 1; }
owned() {
  [ -L "$1" ] && [ "$1" -ef "$src" ] && { [ "$1" = "$legacy" ] || [ "$(readlink "$1")" = "$src" ]; }
}
case "${1:-install}" in
  --uninstall)
    if [ -L "$target" ] && [ "$target" -ef "$src" ] && ! owned "$target"; then
      echo "The S’more X link is indirect. Nothing changed." >&2
      exit 1
    fi
    if ! owned "$target" && ! owned "$legacy"; then
      echo "No link to this checkout found. Nothing changed." >&2
      exit 1
    fi
    if owned "$legacy"; then unlink "$legacy"; fi
    if owned "$target"; then unlink "$target"; fi
    echo "Removed the S’more X link. Your drafts are unchanged."
    ;;
  install)
    if owned "$target"; then
      echo "S’more X is already linked. Reload the plugin to load updates."
    elif [ -e "$target" ] || [ -L "$target" ]; then
      printf 'An existing plugin is installed at %s. Nothing changed.\n' "$target" >&2
      exit 1
    else
      mkdir -p "$dir"
      ln -s "$src" "$target"
      echo "Linked S’more X. Keep this folder and review its permissions in OpenCode Desktop."
    fi
    if owned "$legacy"; then unlink "$legacy"; fi
    ;;
  *) echo "Usage: sh install.sh [--uninstall]" >&2; exit 2 ;;
esac
