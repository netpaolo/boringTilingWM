#!/bin/bash
# SPDX-FileCopyrightText: 2026 Paolo Raccuglia
# SPDX-License-Identifier: GPL-3.0-or-later

# Tries the extension in real GNOME Shells without a screen, one per scenario, in parallel.
# They have their own settings, folders and D-Bus: the current session is not touched.
set -u
cd "$(dirname "$0")/../.."
export TILING_UUID=boringTilingWM@netpaolo.github.io
TEST_UUID=test@boringTilingWM
LIMIT=60 # seconds, in case the shell hangs

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

run() {
    local scenario=$1 dir=$work/$1
    shift
    local extensions=$dir/data/gnome-shell/extensions
    mkdir -p "$dir"/{home,config,cache,state} "$extensions"/{$TILING_UUID,$TEST_UUID}
    mkdir -m 700 "$dir/run"
    cp -r ./*.js metadata.json stylesheet.css icon.png schemas "$extensions/$TILING_UUID"
    glib-compile-schemas "$extensions/$TILING_UUID/schemas"
    cp test/shell/*.js "$extensions/$TEST_UUID"
    echo "{\"uuid\": \"$TEST_UUID\", \"name\": \"test\", \"description\": \"test\", \"shell-version\": [\"51\"]}" \
        > "$extensions/$TEST_UUID/metadata.json"

    # version validation is off to try the extension on new GNOME versions too
    env -u DISPLAY -u WAYLAND_DISPLAY TEST_SCENARIO="$scenario" GSETTINGS_BACKEND=keyfile \
        HOME="$dir/home" XDG_CONFIG_HOME="$dir/config" XDG_DATA_HOME="$dir/data" \
        XDG_CACHE_HOME="$dir/cache" XDG_STATE_HOME="$dir/state" XDG_RUNTIME_DIR="$dir/run" \
        dbus-run-session -- bash -c '
            gsettings set org.gnome.shell disable-extension-version-validation true
            gsettings set org.gnome.shell welcome-dialog-last-shown-version 999
            # the pointer starts in the corner: it would open the overview
            gsettings set org.gnome.desktop.interface enable-hot-corners false
            gsettings set org.gnome.shell enabled-extensions "[\"$TILING_UUID\", \"$0\"]"
            exec timeout "$@"' \
        "$TEST_UUID" "$LIMIT" gnome-shell --headless --wayland-display "test-$scenario" "$@" \
        > "$dir/log" 2>&1
}

run single --virtual-monitor 1600x900 &
run dual --virtual-monitor 1600x900 --virtual-monitor 1280x1024 &
wait

failed=0
for scenario in single dual; do
    log=$work/$scenario/log
    echo "--- $scenario"
    sed -n 's/^.*TEST \(ok\|FAIL\)/\1/p' "$log"
    if grep -q 'TEST FAIL' "$log"; then
        failed=1
    fi
    if ! grep -q 'TEST END' "$log"; then
        echo 'FAIL did not finish; errors in the log:'
        grep -A5 -E 'JS ERROR|CRITICAL|command not found' "$log" | head -n 30
        failed=1
    fi
    # an error in the extension is a failure even if the windows are in the right place
    if grep -A5 'JS ERROR' "$log" | grep "$TILING_UUID"; then
        echo 'FAIL errors in the extension'
        failed=1
    fi
done
exit $failed
