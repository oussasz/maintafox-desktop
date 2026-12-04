#!/usr/bin/env bash
# Removes the Wayland client libraries that the Tauri AppImage bundles, then packs the AppImage again.
#
# Why: the AppImage carries the libwayland-* of the Ubuntu it was built on. On a newer system
# (seen on Ubuntu 26.04, 2026-12-02) WebKit then pairs that old libwayland with the system's Mesa,
# fails with "Could not create default EGL display: EGL_BAD_PARAMETER" and the window stays blank.
# libwayland is part of every desktop that runs Wayland, so the system copy is always there; the
# usual Tauri fix is to leave it out of the AppImage.
#
# Usage: scripts/linux/drop-bundled-wayland.sh path/to/App.AppImage   (replaced in place)
# Packs with the linuxdeploy AppImage plugin that `tauri build` has just downloaded (no new tool).
set -euo pipefail

appimage="$(realpath "$1")"
[ -f "$appimage" ] || { echo "no AppImage at $1" >&2; exit 1; }

cache="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
plugin="$(find "$cache" -maxdepth 1 -name 'linuxdeploy-plugin-appimage*.AppImage' | head -n 1)"
[ -n "$plugin" ] || { echo "linuxdeploy AppImage plugin not found in $cache (run tauri build first):" >&2; ls -la "$cache" >&2 || true; exit 1; }
chmod +x "$plugin"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"
chmod +x "$appimage"
"$appimage" --appimage-extract >/dev/null

removed=$(find squashfs-root/usr/lib -maxdepth 1 -name 'libwayland-*.so*' -print -delete | wc -l)
[ "$removed" -gt 0 ] || { echo "no bundled libwayland found: nothing to do"; exit 0; }
echo "removed $removed bundled libwayland libraries"
# Extracted under mktemp's 0700 directory: appimagetool refuses an AppDir other users could not read.
chmod -R a+rX squashfs-root

out="$work/repacked.AppImage"
APPIMAGE_EXTRACT_AND_RUN=1 ARCH=x86_64 NO_APPSTREAM=1 LDAI_NO_APPSTREAM=1 LDAI_OUTPUT="$out" OUTPUT="$out" \
  "$plugin" --appdir squashfs-root >/dev/null
[ -s "$out" ] || { echo "repacking produced no AppImage" >&2; exit 1; }

# The packed AppImage starts and holds no libwayland.
mkdir check && cd check
chmod +x "$out"
"$out" --appimage-extract >/dev/null
[ -x squashfs-root/AppRun ] || { echo "repacked AppImage has no AppRun" >&2; exit 1; }
if find squashfs-root/usr/lib -maxdepth 1 -name 'libwayland-*.so*' | grep -q .; then
  echo "repacked AppImage still bundles libwayland" >&2
  exit 1
fi
mv -f "$out" "$appimage"
echo "repacked $(basename "$appimage") without the bundled libwayland"
