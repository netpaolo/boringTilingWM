// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

// Runs inside the GNOME Shell started by run.sh, next to the real extension: it opens
// windows, uses them as a person would and checks where they end up.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const POLL_MS = 50;
const QUIET_MS = 800; // longer than SETTLE_MS in wm.js
const TIMEOUT_MS = 8000;
const FLOATING = 'test.floating';

const print = text => printerr(`TEST ${text}`);
const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

const is = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    print(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};

const windows = () => global.get_window_actors().map(a => a.meta_window).filter(w => w.title);
const find = title => windows().find(w => w.title === title);
const rect = win => {
    const {x, y, width, height} = win.get_frame_rect();
    return [x, y, width, height];
};
/** Everything that matters about the windows, in a form that can be compared. */
const state = () => windows().map(w => [
    w.title, w.get_workspace().index(), w.get_monitor(), ...rect(w), w.is_maximized(), w.fullscreen,
].join(' ')).sort();
const stacking = () => global.display.sort_windows_by_stacking(windows()).map(w => w.title);
const borderColor = () => {
    const border = global.window_group.get_children().find(c => c.style_class === 'boring-tiling-focus');
    const {red, green, blue} = border.get_theme_node().get_border_color(St.Side.TOP);
    return [red, green, blue];
};
const workArea = monitor => {
    const {x, y, width, height} = Main.layoutManager.getWorkAreaForMonitor(monitor);
    return [x, y, width, height];
};
const monitorRect = monitor => {
    const {x, y, width, height} = Main.layoutManager.monitors[monitor];
    return [x, y, width, height];
};

async function until(what, condition) {
    for (let time = 0; !condition(); time += POLL_MS) {
        if (time > TIMEOUT_MS)
            throw new Error(`timed out waiting for ${what}`);
        await sleep(POLL_MS);
    }
}

/** Waits until nothing has changed for a while. */
async function settle() {
    let last = '', quiet = 0;
    for (let time = 0; quiet < QUIET_MS && time < TIMEOUT_MS; time += POLL_MS) {
        await sleep(POLL_MS);
        const now = JSON.stringify([state(), stacking()]);
        quiet = now === last ? quiet + POLL_MS : 0;
        last = now;
    }
}

/** Do the windows cover the monitor's grid exactly, without overlapping? */
function isTiled(monitor, titles, gap) {
    const [x, y, width, height] = workArea(monitor);
    const rects = titles.map(t => rect(find(t)));
    const inside = rects.every(r => r[0] >= x + gap && r[1] >= y + gap &&
        r[0] + r[2] <= x + width - gap && r[1] + r[3] <= y + height - gap);
    const apart = rects.every((a, i) => rects.slice(i + 1).every(b =>
        a[0] + a[2] + gap <= b[0] || b[0] + b[2] + gap <= a[0] ||
        a[1] + a[3] + gap <= b[1] || b[1] + b[3] + gap <= a[1]));
    // each window takes its gap with it: together they fill the area
    const filled = rects.reduce((sum, r) => sum + (r[2] + gap) * (r[3] + gap), 0);
    return inside && apart && filled === (width - gap) * (height - gap);
}

export default class TestExtension extends Extension {
    enable() {
        // enable() may be called again, e.g. when other extensions change
        this._running ??= this._run();
    }

    disable() {}

    async _run() {
        try {
            const seat = global.stage.context.get_backend().get_default_seat();
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
            this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            // the shell starts in the overview, where shortcuts and drags do not work
            await until('the shell to start', () => !Main.layoutManager._startingUp);
            Main.overview.hide();
            await until('the overview to close', () => !Main.overview.visible);
            this._tiling = Main.extensionManager.lookup(GLib.getenv('TILING_UUID')).stateObj.getSettings();
            this._gap = this._tiling.get_int('gap');
            await this[GLib.getenv('TEST_SCENARIO')]();
            print('END');
        } catch (e) {
            print(`FAIL ${e}\n${e.stack}`);
        }
        global.context.terminate();
    }

    // --- actions ---

    async _open(title, app = 'test.tiled') {
        Gio.Subprocess.new(['gjs', '-m', `${this.path}/window.js`, title, app], Gio.SubprocessFlags.NONE);
        // it exists before it has a size
        await until(`window ${title}`, () => find(title)?.get_frame_rect().width > 0);
        await settle();
    }

    async _focus(title) {
        find(title).activate(global.get_current_time());
        await sleep(200);
    }

    async _do(title, method, ...args) {
        find(title)[method](...args);
        await settle();
    }

    _key(key, pressed) {
        this._keyboard.notify_keyval(GLib.get_monotonic_time(), key,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    }

    async _shortcut(...keys) {
        keys.forEach(key => this._key(key, true));
        await sleep(50);
        keys.reverse().forEach(key => this._key(key, false));
        await settle();
    }

    /** Drags a window with Super and the left button. */
    async _drag(title, x, y) {
        const button = pressed => this._pointer.notify_button(GLib.get_monotonic_time(),
            Clutter.BUTTON_PRIMARY, pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
        const moveTo = async (px, py) => {
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), px, py);
            await sleep(50);
        };
        await this._focus(title);
        const [wx, wy, width, height] = rect(find(title));
        const from = [wx + width / 2, wy + height / 2];
        await moveTo(...from);
        this._key(Clutter.KEY_Super_L, true);
        await sleep(50);
        button(true);
        await sleep(50);
        for (let i = 1; i <= 5; i++)
            await moveTo(from[0] + (x - from[0]) * i / 5, from[1] + (y - from[1]) * i / 5);
        await sleep(100);
        button(false);
        await sleep(50);
        this._key(Clutter.KEY_Super_L, false);
        await settle();
    }

    // --- scenarios ---

    /** One monitor. */
    async single() {
        const gap = this._gap;
        await this._open('a');
        const alone = state(), accent = borderColor();
        const toggleFloat = () => this._shortcut(Clutter.KEY_Super_L, Clutter.KEY_t);
        const [ax, ay, aw, ah] = workArea(0);
        const [w, h] = [Math.round(aw * 0.6), Math.round(ah * 0.6)];
        const reduced = [ax + Math.round((aw - w) / 2), ay + Math.round((ah - h) / 2), w, h];
        this._tiling.set_string('detached-border-color', 'rgb(1,2,3)');
        await toggleFloat();
        is('a lone window shrinks when detached', rect(find('a')), reduced);
        is('and its border changes color', borderColor(), [1, 2, 3]);
        await toggleFloat();
        is('tiled again, it goes back', [state(), borderColor()], [alone, accent]);
        await this._do('a', 'maximize');
        await toggleFloat();
        is('a maximized one shrinks too', rect(find('a')), reduced);
        await toggleFloat();

        await this._open('b');
        const pair = state();
        await toggleFloat();
        is('with others on the screen the size stays', state(), pair);
        await toggleFloat();
        await this._open('c');
        is('three windows are tiled', isTiled(0, ['a', 'b', 'c'], gap), true);

        const grid = state();
        for (const title of ['a', 'c']) {
            const others = grid.filter(s => !s.startsWith(title));
            const rest = () => state().filter(s => !s.startsWith(title));
            await this._focus(title);
            await this._do(title, 'maximize');
            is(`${title} maximized covers the work area`, rect(find(title)), workArea(0));
            is(`${title} maximized leaves the others alone`, rest(), others);
            await this._do(title, 'unmaximize');
            is(`${title} restored goes back`, state(), grid);
            await this._do(title, 'make_fullscreen');
            is(`${title} fullscreen covers the monitor`, rect(find(title)), monitorRect(0));
            // browsers cancel the fullscreen of a video if their window is moved
            is(`${title} fullscreen leaves the others alone`, rest(), others);
            is(`${title} fullscreen stays in its workspace`, find(title).get_workspace().index(), 0);
            await this._do(title, 'unmake_fullscreen');
            is(`${title} out of fullscreen goes back`, state(), grid);
        }

        await this._drag('a', 800, 0);
        is('dragging to the top edge maximizes', find('a').is_maximized(), true);
        await this._do('a', 'unmaximize');
        is('and restoring goes back', state(), grid);

        await this._do('a', 'maximize');
        await this._open('d');
        is('a new window next to a maximized one', find('a').is_maximized(), false);
        is('the two are tiled', isTiled(0, ['a', 'b', 'c', 'd'], gap), true);

        this._tiling.set_strv('floating-apps', [FLOATING]);
        const four = state();
        await this._open('f', FLOATING);
        is('a floating app leaves the grid alone', state().filter(s => !s.startsWith('f')), four);
        await this._focus('a');
        is('it stays above', stacking().at(-1), 'f');
        await this._do('a', 'make_fullscreen');
        is('but not above a fullscreen window', stacking().at(-1), 'a');
        await this._do('a', 'unmake_fullscreen');
        is('then it is above again', stacking().at(-1), 'f');

        for (const title of ['f', 'd', 'b'])
            await this._do(title, 'delete', global.get_current_time());
        is('closing windows fills the space', isTiled(0, ['a', 'c'], gap), true);

        const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        is('GNOME snapping is off', mutter.get_boolean('edge-tiling'), false);
        const two = state();
        this._tiling.set_boolean('enabled', false);
        await settle();
        is('turning tiling off moves nothing', state(), two);
        is('and restores GNOME snapping', mutter.get_boolean('edge-tiling'), true);
    }

    /** Two monitors side by side. */
    async dual() {
        const gap = this._gap;
        const monitors = Main.layoutManager.monitors;
        is('two monitors', monitors.length, 2);
        const first = Main.layoutManager.primaryIndex, second = 1 - first;
        const toSecond = monitors[second].x > monitors[first].x ? Clutter.KEY_Right : Clutter.KEY_Left;
        const toFirst = toSecond === Clutter.KEY_Right ? Clutter.KEY_Left : Clutter.KEY_Right;
        const move = key => this._shortcut(
            Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_Super_L, key);
        const where = title => find(title).get_monitor();

        for (const title of ['a', 'b'])
            await this._open(title);
        if (where('a') !== first || where('b') !== first) {
            for (const title of ['a', 'b'])
                await this._do(title, 'move_to_monitor', first);
        }
        is('two windows on the first monitor', isTiled(first, ['a', 'b'], gap), true);

        await this._focus('b');
        for (let i = 0; i < 2 && where('b') === first; i++)
            await move(toSecond); // the first time it may only swap with its neighbor
        is('the shortcut moves it to the second monitor', where('b'), second);
        is('each fills its monitor', [isTiled(first, ['a'], gap), isTiled(second, ['b'], gap)], [true, true]);

        const apart = state();
        for (const [on, off] of [['maximize', 'unmaximize'], ['make_fullscreen', 'unmake_fullscreen']]) {
            await this._do('b', on);
            is(`${on} on the second monitor`, rect(find('b')),
                on === 'maximize' ? workArea(second) : monitorRect(second));
            await this._do('b', off);
            is(`${off} goes back`, state(), apart);
        }

        const {x, y, width, height} = monitors[second];
        await this._drag('a', x + width / 2, y);
        is('dragging to the top edge of the other monitor maximizes there',
            [where('a'), find('a').is_maximized()], [second, true]);
        await this._do('a', 'unmaximize');
        is('restored, it is tiled there', isTiled(second, ['a', 'b'], gap), true);

        await this._focus('a');
        for (let i = 0; i < 2 && where('a') === second; i++)
            await move(toFirst);
        is('the shortcut moves it back', [where('a'), isTiled(first, ['a'], gap)], [first, true]);

        await this._drag('a', x + width - 50, y + height / 2);
        is('dropping it on a window of the other monitor tiles it there',
            [where('a'), isTiled(second, ['a', 'b'], gap)], [second, true]);
    }
}
