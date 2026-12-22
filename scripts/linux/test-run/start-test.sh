#!/usr/bin/env bash
# Starts the Maintafox Linux TEST app sealed off from your own Maintafox.
#
#   bash start-test.sh            start the test app
#   bash start-test.sh --check    check the box and the screen, without opening a window
#
# Inside the sealed box (bubblewrap) the app sees the system folders only: not your home folder, not
# your other drives, not your session bus. Your screen and clipboard are shared, as with any program.
#  - its data is in ~/maintafox-test (set MAINTAFOX_TEST_DIR to use another folder);
#  - its keys are kept in a file of that folder, never in your login keyring;
#  - it has its own machine id, so the licence counts it as a separate PC;
#  - your own ~/.local/share/systems.maintafox.desktop is not visible to it.
# To import a file (photo, spreadsheet, document), put it in ~/maintafox-test/box/files first.
#
# MAINTAFOX_TEST_DISPLAY=broadway shows the window as a web page on 127.0.0.1:8095 instead
# (used to check the script without a screen).
set -euo pipefail

self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
here="$(dirname "$self")"
die() {
  echo "start-test: $*" >&2
  exit 1
}

# --- inside the box ----------------------------------------------------------------------------
if [ "${1:-}" = "--inside" ]; then
  # Nothing of the real account may be visible; if something is, do not start the app.
  for entry in /home/* /media/* /mnt/* /run/media/* /run/user/*/bus /run/user/*/keyring; do
    [ -e "$entry" ] || continue
    case "$entry" in
      /home/maintafox-*) ;;
      *) die "the box is not sealed ($entry is visible): not starting" ;;
    esac
  done
  case "${DBUS_SESSION_BUS_ADDRESS:-}" in
    "" | */run/user/*) die "the box has no private session bus: not starting" ;;
  esac

  python3 -I -W ignore::DeprecationWarning /home/maintafox-kit/test-keyring.py &
  keyring=$!
  ready=""
  for _ in $(seq 50); do
    if dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
      org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null |
      grep -q "boolean true"; then
      ready=1
      break
    fi
    kill -0 "$keyring" 2>/dev/null || break
    sleep 0.2
  done
  [ -n "$ready" ] || die "the test keyring did not start"

  if [ -n "${MT_CHECK:-}" ]; then
    python3 -I -c 'import gi, sys; gi.require_version("Gdk", "3.0"); from gi.repository import Gdk; sys.exit(0 if Gdk.Display.get_default() else 1)' ||
      die "the box cannot reach your screen"
    if getent hosts api.maintafox.systems >/dev/null; then
      echo "start-test: server name found"
    else
      echo "start-test: server name NOT found (no network?)"
    fi
    echo "start-test: check passed (box sealed, test keyring ready, screen reachable)"
    exit 0
  fi

  if [ "${GDK_BACKEND:-}" != broadway ]; then
    exec /home/maintafox-app/squashfs-root/AppRun
  fi
  # Web-page display (script check only). The app's launcher forces X11, so it is bypassed here.
  broadwayd --address 127.0.0.1 --port "${MT_BROADWAY_PORT:-8095}" "$BROADWAY_DISPLAY" &
  sleep 2
  export APPDIR=/home/maintafox-app/squashfs-root
  cd "$APPDIR"
  set +eu +o pipefail # the app's own hooks are not written for strict mode
  # shellcheck disable=SC1090
  for hook in apprun-hooks/*.sh; do source "$hook"; done
  export GDK_BACKEND=broadway
  exec ./AppRun.wrapped
fi

# --- outside the box ---------------------------------------------------------------------------
[ "$(id -u)" -ne 0 ] || die "do not run this with sudo"
for tool in bwrap dbus-run-session dbus-send python3 sha256sum realpath flock getent; do
  command -v "$tool" >/dev/null || die "missing '$tool': sudo apt install bubblewrap dbus python3"
done
python3 -I -c 'import gi, cryptography; gi.require_version("Gtk", "3.0"); from gi.repository import Gio' \
  2>/dev/null || die "missing Python parts: sudo apt install python3-gi python3-cryptography gir1.2-gtk-3.0"
bwrap --ro-bind / / true 2>/dev/null || die "bubblewrap is not allowed to run on this system"

check=""
if [ "${1:-}" = "--check" ]; then
  check=1
  shift
fi
pkg="${1:-$here/maintafox-test-app.bin}"
[ -f "$pkg" ] || die "app file not found: $pkg"
[ -f "$here/test-keyring.py" ] || die "test-keyring.py must be next to this script"

# The test folder: a normal folder inside your home, never a hidden one (your own Maintafox data is
# under ~/.local). Links are followed first.
home_real="$(realpath -m "$HOME")"
case "$home_real" in
  /home/?*) ;;
  *) die "this script expects your home folder under /home, not $home_real" ;;
esac
test_dir="$(realpath -m "${MAINTAFOX_TEST_DIR:-$HOME/maintafox-test}")"
case "$test_dir" in
  "$home_real"/.*) die "choose a folder that is not hidden, not $test_dir" ;;
  "$home_real"/?*) ;;
  *) die "the test folder must be inside your home folder, not $test_dir" ;;
esac

umask 077
box="$test_dir/box"
kit="$test_dir/kit"
# These are shown inside the box: a link here could lead to your real folders.
for path in "$box" "$test_dir/app" "$kit" "$test_dir/lock" "$test_dir/machine-id" "$test_dir/test-bus.conf"; do
  [ ! -L "$path" ] || die "$path is a link: remove it"
done
mkdir -p "$box/data" "$box/config" "$box/cache" "$box/state" "$box/files" "$test_dir/app" "$kit"
# One copy at a time: two would share the same test database and key file.
exec 9>>"$test_dir/lock"
flock -n 9 || die "the test app is already running with $test_dir"
# Only these two files go into the box, never the folder they were unpacked in (which could be
# your whole home).
cp --remove-destination "$self" "$kit/start-test.sh"
cp --remove-destination "$here/test-keyring.py" "$kit/test-keyring.py"

# Unpack the app once per build (no FUSE needed, and nothing of the app runs here).
sum="$(sha256sum "$pkg" | cut -c1-12)"
app="$test_dir/app/$sum"
if [ ! -d "$app" ]; then
  echo "start-test: unpacking the app (first start of this build)..."
  new="$(mktemp -d "$test_dir/app/.new.XXXXXX")"
  cp "$pkg" "$new/pkg.AppImage"
  chmod u+x "$new/pkg.AppImage"
  (cd "$new" && ./pkg.AppImage --appimage-extract >/dev/null)
  rm "$new/pkg.AppImage"
  [ -x "$new/squashfs-root/AppRun" ] || die "could not unpack $pkg"
  mv "$new" "$app"
fi

# A machine id of its own, so this copy is never taken for your installed Maintafox.
[ -s "$test_dir/machine-id" ] ||
  head -c16 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$test_dir/machine-id"

# A private session bus with no services: your session bus and keyring cannot be reached.
cat >"$test_dir/test-bus.conf" <<'XML'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
XML

runtime="/run/user/$(id -u)"
# Only system folders are shown: anything else (your home, other drives wherever they are mounted)
# simply does not exist inside.
box_args=(
  --ro-bind /usr /usr
  --ro-bind /etc /etc
  --ro-bind /sys /sys
  --tmpfs /run --tmpfs /tmp --tmpfs /var
  --symlink /run /var/run
  --ro-bind-try /var/cache/fontconfig /var/cache/fontconfig
  # Server names (DNS) and printers.
  --ro-bind-try /run/systemd/resolve /run/systemd/resolve
  --ro-bind-try /run/NetworkManager/resolv.conf /run/NetworkManager/resolv.conf
  --ro-bind-try /run/cups /run/cups
  --dev /dev --proc /proc --unshare-pid --die-with-parent
  --dev-bind-try /dev/dri /dev/dri
  --dev-bind-try /dev/nvidia0 /dev/nvidia0
  --dev-bind-try /dev/nvidiactl /dev/nvidiactl
  --dev-bind-try /dev/nvidia-modeset /dev/nvidia-modeset
  --perms 0700 --dir "$runtime"
  --bind "$box" /home/maintafox-test
  --ro-bind "$app" /home/maintafox-app
  --ro-bind "$kit" /home/maintafox-kit
  --ro-bind "$test_dir/test-bus.conf" "$runtime/test-bus.conf"
  --ro-bind "$test_dir/machine-id" /etc/machine-id
)
for dir in bin sbin lib lib32 lib64 libx32; do
  if [ -L "/$dir" ]; then
    box_args+=(--symlink "$(readlink "/$dir")" "/$dir")
  elif [ -d "/$dir" ]; then
    box_args+=(--ro-bind "/$dir" "/$dir")
  fi
done
env_args=(
  --clearenv
  --setenv PATH /usr/bin:/bin
  --setenv LANG "${LANG:-C.UTF-8}"
  --setenv HOME /home/maintafox-test
  --setenv XDG_DATA_HOME /home/maintafox-test/data
  --setenv XDG_CONFIG_HOME /home/maintafox-test/config
  --setenv XDG_CACHE_HOME /home/maintafox-test/cache
  --setenv XDG_STATE_HOME /home/maintafox-test/state
  --setenv XDG_RUNTIME_DIR "$runtime"
  --setenv NO_AT_BRIDGE 1
  --setenv WEBKIT_DISABLE_DMABUF_RENDERER 1
  # WebKit's own sandbox cannot start inside this one; the box above is the sandbox.
  --setenv WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS 1
)

if [ "${MAINTAFOX_TEST_DISPLAY:-}" = broadway ]; then
  command -v broadwayd >/dev/null || die "missing broadwayd"
  display_args=(
    --setenv GDK_BACKEND broadway --setenv BROADWAY_DISPLAY :7
    --setenv MT_BROADWAY_PORT "${MAINTAFOX_TEST_PORT:-8095}"
    --setenv LIBGL_ALWAYS_SOFTWARE 1 --setenv WEBKIT_DISABLE_COMPOSITING_MODE 1
  )
elif [ -n "${DISPLAY:-}" ]; then
  # The app draws through X11 (on a Wayland session, through Xwayland).
  number="${DISPLAY#*:}"
  number="${number%%.*}"
  display_args=(
    --ro-bind-try "/tmp/.X11-unix/X$number" "/tmp/.X11-unix/X$number"
    --setenv DISPLAY "$DISPLAY" --setenv GDK_BACKEND x11
  )
  authority="${XAUTHORITY:-$HOME/.Xauthority}"
  if [ -f "$authority" ]; then
    display_args+=(--ro-bind "$authority" "$runtime/xauth" --setenv XAUTHORITY "$runtime/xauth")
  fi
  # Same light or dark window as your desktop (the app cannot ask it from inside the box).
  if [ "$(gsettings get org.gnome.desktop.interface color-scheme 2>/dev/null || true)" = "'prefer-dark'" ]; then
    display_args+=(--setenv APPIMAGE_GTK_THEME Adwaita:dark)
  fi
else
  die "no screen found (run this from your desktop session)"
fi
[ -z "$check" ] || display_args+=(--setenv MT_CHECK 1)

echo "start-test: test data in $test_dir (your own Maintafox is not touched)"
exec bwrap "${box_args[@]}" "${env_args[@]}" "${display_args[@]}" --chdir /home/maintafox-test \
  dbus-run-session --config-file="$runtime/test-bus.conf" -- bash /home/maintafox-kit/start-test.sh --inside
