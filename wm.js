// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Highlight} from './highlight.js';
import {Tree, dropSide, swap} from './tree.js';

const RESIZE_STEP = 60;
const MAX_GROW = 2; // then accept that the app stays smaller than its slot
const SETTLE_MS = 500; // time given to apps to resize
const POINTER_MS = 30; // how often the pointer is checked while dragging
const DIRECTIONS = {
    left: {vertical: false, forward: false, screen: Meta.DisplayDirection.LEFT},
    right: {vertical: false, forward: true, screen: Meta.DisplayDirection.RIGHT},
    up: {vertical: true, forward: false, screen: Meta.DisplayDirection.UP},
    down: {vertical: true, forward: true, screen: Meta.DisplayDirection.DOWN},
};
const MOVE_OPS = [
    Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED, Meta.GrabOp.KEYBOARD_MOVING,
];

const box = r => ({x: r.x, y: r.y, width: r.width, height: r.height});
const contains = (r, x, y) =>
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
// showing_on_its_workspace() alone is also true for windows on other workspaces
const isVisible = win => win.showing_on_its_workspace() &&
    win.located_on_workspace(global.workspace_manager.get_active_workspace());
const isBig = win => win.fullscreen || win.is_maximized();

/**
 * Signals never change the layout: they only request a _sync(), which compares
 * the live windows with the trees (one per workspace and monitor) and realigns them.
 */
export class WindowManager {
    constructor(settings) {
        this._settings = settings;
        this._entries = new Map(); // MetaWindow -> {leaf, screen, ready, fresh, floating, ids}
        this._screens = []; // {workspace, monitor, tree}
        this._grab = null;
        this._syncId = 0;
        this._settleId = 0;
        this._order = 0;

        this._highlight = new Highlight(settings, win => !!this._entries.get(win)?.leaf);
        this._preview = new St.Widget({style_class: 'boring-tiling-preview', visible: false});
        Main.uiGroup.add_child(this._preview);
        this._refused = null; // window to flash at the next _sync()

        const sync = () => this._queueSync();
        this._signals = [
            [global.display, 'window-created', (_d, win) => this._track(win, false)],
            [global.display, 'window-entered-monitor', sync],
            [global.display, 'workareas-changed', sync],
            [global.display, 'notify::focus-window', () => this._focusChanged()],
            [global.display, 'grab-op-begin', (_d, win, op) => this._grabBegin(win, op)],
            [global.display, 'grab-op-end', () => this._grabEnd()],
            [settings, 'changed::enabled', sync],
            [settings, 'changed::gap', sync],
            [settings, 'changed::center-single', sync],
            [settings, 'changed::isolate-big', sync],
            [settings, 'changed::floating-apps', sync],
        ].map(([obj, name, fn]) => [obj, obj.connect(name, fn)]);

        global.get_window_actors().forEach(a => this._track(a.meta_window, true));
        this._focusChanged();
    }

    destroy() {
        this._signals.forEach(([obj, id]) => obj.disconnect(id));
        for (const [win, entry] of [...this._entries]) {
            this._keepAbove(win, entry, false);
            this._untrack(win);
        }
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._releaseGrab();
        this._highlight.destroy();
        this._preview.destroy();
    }

    // --- commands ---

    focus(direction) {
        const win = global.display.focus_window;
        if (!win || !this._enabled)
            return;
        const {vertical, forward} = DIRECTIONS[direction];
        const [pos, len, xpos, xlen] = vertical
            ? ['y', 'height', 'x', 'width'] : ['x', 'width', 'y', 'height'];
        const tile = this._entries.get(win)?.leaf?.rect;
        const from = tile ?? win.get_frame_rect();
        const center = (r, p, l) => r[p] + r[l] / 2;

        // the nearest one in that direction; if tied, the best aligned
        let best = null, bestScore = Infinity;
        for (const [other, {leaf, raised}] of this._entries) {
            if (other === win || !(leaf || raised) || !isVisible(other))
                continue;
            const r = leaf?.rect ?? other.get_frame_rect();
            const [a, b] = forward ? [from, r] : [r, from];
            const dist = center(b, pos, len) - center(a, pos, len);
            // between tiles the center is not enough: it must lie entirely past the edge
            if (dist <= 0 || (tile && leaf && b[pos] < a[pos] + a[len]))
                continue;
            const overlap = Math.min(r[xpos] + r[xlen], from[xpos] + from[xlen]) -
                Math.max(r[xpos], from[xpos]);
            const score = dist + (overlap > 0 ? 0 : 1e5) +
                Math.abs(center(r, xpos, xlen) - center(from, xpos, xlen)) / 1e4;
            if (score < bestScore)
                [best, bestScore] = [other, score];
        }
        best?.activate(global.get_current_time());
    }

    move(direction) {
        const {vertical, forward, screen: side} = DIRECTIONS[direction];
        this._withFocused((leaf, tree, win) => {
            if (tree.move(leaf, vertical, forward))
                return true;
            const monitor = global.display.get_monitor_neighbor_index(win.get_monitor(), side);
            if (monitor < 0)
                return false;
            this._moveToMonitor(win, monitor);
            return true;
        });
    }

    stack() {
        this._withFocused((leaf, tree) => {
            tree.stack(leaf);
            return tree.leaves().length > 1;
        });
    }

    rotate() {
        this._withFocused((leaf, tree) => {
            tree.rotate(leaf);
            return tree.leaves().length > 1;
        });
    }

    resize(vertical, sign) {
        this._withFocused((leaf, tree) => tree.resize(leaf, vertical, sign * RESIZE_STEP));
    }

    /** Floats or tiles the whole app; dialogs and the like only for themselves. */
    toggleFloat() {
        const win = global.display.focus_window;
        const entry = this._entries.get(win);
        if (!entry || !this._enabled)
            return;
        const detach = !!entry.leaf || entry.homeless;
        const app = this._isSpecial(win, entry) ? null : this._appId(win);
        entry.floating = app ? null : detach;
        if (app) {
            const others = this._settings.get_strv('floating-apps').filter(id => id !== app);
            this._settings.set_strv('floating-apps', detach ? [...others, app] : others);
        }
        if (entry.leaf) {
            this._drop(entry);
            win.raise();
        }
        this._queueSync();
    }

    // --- windows ---

    get _enabled() {
        return this._settings.get_boolean('enabled');
    }

    /** Runs a command on the focused window; `fn` returns false if it had no effect. */
    _withFocused(fn) {
        const win = global.display.focus_window;
        const entry = this._entries.get(win);
        if (!entry || !this._enabled || this._grab)
            return;
        if (!entry.leaf) {
            this._refuse(win); // floating: it has no place in the grid
            return;
        }
        const {tree} = entry.screen;
        const fitted = tree.fits();
        const undo = tree.snapshot();
        const done = fn(entry.leaf, tree, win);
        const cramped = fitted && !tree.fits();
        if (cramped)
            undo(); // they would not fit: better to do nothing
        if (!done || cramped)
            this._refuse(win);
        this._queueSync();
    }

    /** Signals that the command is not possible, once the window is in its place. */
    _refuse(win) {
        this._refused = win;
        this._queueSync();
    }

    _track(win, ready) {
        if (this._entries.has(win) || win.is_override_redirect())
            return;
        const entry = {
            leaf: null, screen: null,
            place: null, // last {workspace, monitor} it belonged to, to tell when it moves
            heading: null, // monitor it is moving to, until it gets there
            homeless: false, // should be tiled but there is no room
            order: 0, // insertion order
            observed: [0, 0], // sizes below which the app refused to shrink
            oversized: 0,
            undersized: 0, // attempts to make it fill its assigned slot, or go there
            placed: false, // alone on its screen and moved by the user: no longer centered
            ready, // false until the window has drawn something
            fresh: true, // the first insertion removes maximization
            raised: false, // kept above the others by us
            big: null, // was it maximized or fullscreen at the last _sync()? null = never seen
            enlarged: false, // became big just now, until _settle()
            floating: null, // choice for this window only; null = same as its app
            ids: [],
        };
        this._entries.set(win, entry);

        const sync = () => this._queueSync();
        const on = (obj, name, fn) => entry.ids.push([obj, obj.connect(name, fn)]);
        // From here on the window must not be touched: moving it while Mutter
        // destroys it segfaults the whole shell.
        on(win, 'unmanaging', () => this._untrack(win));
        on(win, 'workspace-changed', sync);
        for (const prop of ['minimized', 'fullscreen', 'above', 'on-all-workspaces', 'wm-class',
            'maximized-horizontally', 'maximized-vertically'])
            on(win, `notify::${prop}`, sync);
        on(win, 'size-changed', () => this._forgetObserved(win, entry));
        if (!ready) {
            on(win.get_compositor_private(), 'first-frame', () => {
                entry.ready = true;
                sync();
            });
        }
        sync();
    }

    _untrack(win) {
        const entry = this._entries.get(win);
        if (!entry)
            return;
        this._entries.delete(win);
        entry.ids.forEach(([obj, id]) => obj.disconnect(id));
        this._drop(entry);
        if (this._grab?.win === win) {
            this._releaseGrab();
            this._preview.hide();
        }
        this._highlight.forget(win);
        if (this._refused === win)
            this._refused = null;
        this._queueSync();
    }

    _drop(entry) {
        // the resize snapshot would contain a window that no longer exists
        if (this._grab)
            this._grab.undo = null;
        if (entry.leaf)
            entry.screen.tree.remove(entry.leaf);
        entry.leaf = entry.screen = null;
        entry.placed = false;
    }

    /** It went below the size we thought was its minimum: the app was just slow. */
    _forgetObserved(win, entry) {
        const {width, height} = win.get_frame_rect();
        if (width < entry.observed[0] - 2 || height < entry.observed[1] - 2) {
            entry.observed = [0, 0];
            this._queueSync();
        }
        if (!entry.leaf)
            return;
        if (this._isAlone(entry))
            this._queueSync(); // center it again
        // a newly opened window may go back to the size its app remembers (e.g. Files)
        else if (entry.undersized < MAX_GROW && this._isSmaller(win, entry.leaf.rect))
            this._queueSettle();
    }

    _isSmaller(win, rect) {
        const {width, height} = win.get_frame_rect();
        return width < rect.width - 2 || height < rect.height - 2;
    }

    /** A floating window stays above the grid, or it would vanish at the first click. */
    _keepAbove(win, entry, above) {
        if (above && !entry.raised && !win.is_above()) {
            entry.raised = true;
            win.make_above();
        } else if (!above && entry.raised) {
            entry.raised = false;
            win.unmake_above();
            // it would still be on top, covering the window in use (e.g. the preferences)
            const focused = global.display.focus_window;
            if (focused !== win)
                focused?.raise();
        }
    }

    /** Identifies the app even after a restart; null if it does not declare itself. */
    _appId(win) {
        return win.get_sandboxed_app_id() || win.get_wm_class() || null;
    }

    /** Detached by the user: stays out of the grid until they tile it again. */
    _isDetached(win, entry) {
        return entry.floating ?? this._settings.get_strv('floating-apps').includes(this._appId(win));
    }

    /** Dialogs, fixed-size or always-on-top windows: they float on their own. */
    _isSpecial(win, entry) {
        const big = win.fullscreen || win.get_maximize_flags() !== 0;
        return !!win.get_transient_for() || win.is_skip_taskbar() ||
            (win.is_above() && !entry.raised) || (!big && !win.allows_resize());
    }

    /** Should it be kept above the grid? */
    _isFloating(win, entry) {
        if (!this._enabled || !entry.ready || win.window_type !== Meta.WindowType.NORMAL)
            return false;
        return entry.homeless || (this._isDetached(win, entry) &&
            (entry.floating === true || !this._isSpecial(win, entry)));
    }

    /** Where the window should be tiled, or null if it must float. */
    _targetFor(win, entry) {
        if (!this._enabled || !entry.ready || win.minimized || this._isDetached(win, entry))
            return null;
        const monitor = win.get_monitor();
        if (monitor < 0 || win.window_type !== Meta.WindowType.NORMAL)
            return null;
        // With "workspaces on primary display only", windows on the other monitors
        // appear on all workspaces: there is a single tree there.
        const sticky = win.is_on_all_workspaces();
        if (sticky && monitor === global.display.get_primary_monitor())
            return null;
        if (entry.floating === null && this._isSpecial(win, entry))
            return null;
        const workspace = sticky ? null : win.get_workspace();
        return sticky || workspace ? {workspace, monitor} : null;
    }

    _screenFor({workspace, monitor}) {
        let screen = this._screens.find(s => s.workspace === workspace && s.monitor === monitor);
        if (!screen) {
            const {width, height} = global.display.get_monitor_geometry(monitor);
            screen = {workspace, monitor, tree: new Tree(height > width)};
            this._screens.push(screen);
        }
        return screen;
    }

    // --- layout ---

    _queueSync() {
        this._syncId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        if (this._grab)
            return; // realigned when the drag ends

        for (const [win, entry] of this._entries) {
            if (entry.heading === win.get_monitor())
                entry.heading = null;
        }
        this._trackBig();

        // 1. remove the windows that no longer belong where they are
        const waiting = [];
        for (const [win, entry] of this._entries) {
            const target = this._targetFor(win, entry);
            const {screen} = entry;
            entry.homeless = false;
            if (target && screen && entry.heading !== null)
                continue; // on its way: it is sorted out when it arrives
            if (target && screen?.workspace === target.workspace && screen.monitor === target.monitor) {
                entry.leaf.min = this._minSize(win, entry);
                continue;
            }
            this._drop(entry);
            if (target)
                waiting.push([win, entry, target]);
        }
        this._screens = this._screens.filter(s => s.tree.leaves().length);
        this._screens.forEach(s => this._layout(s));

        // 2. if they do not all fit, find another place for the latest arrivals
        for (const screen of this._screens) {
            while (!screen.tree.fits()) {
                const [win, entry] = [...this._entries].filter(([, e]) => e.screen === screen)
                    .reduce((a, b) => (b[1].order > a[1].order ? b : a));
                this._drop(entry);
                this._layout(screen);
                waiting.push([win, entry, screen]);
            }
        }

        // 3. insert the new ones; those without room float and are retried later
        for (const [win, entry, target] of waiting) {
            if (entry.fresh) {
                entry.fresh = false;
                if (win.get_maximize_flags())
                    win.unmaximize();
            }
            const screen = this._screenFor(target);
            const leaf = screen.tree.insert(win, this._minSize(win, entry));
            if (leaf) {
                Object.assign(entry, {leaf, screen, order: ++this._order, oversized: 0, undersized: 0});
                this._layout(screen);
            } else {
                entry.homeless = true;
            }
        }

        // 4. windows that just arrived, opened or moved here, do not share with maximized ones
        for (const [win, entry] of this._entries) {
            const {place} = entry;
            const now = entry.screen ?? this._targetFor(win, entry);
            if (!now) {
                if (win.minimized)
                    entry.place = null; // when restored it counts as just arrived
                continue;
            }
            entry.place = {workspace: now.workspace, monitor: now.monitor};
            if (entry.leaf && (place?.workspace !== now.workspace || place.monitor !== now.monitor)) {
                // maximized on arrival (dropped at the top edge of another monitor): it was asked for
                if (win.is_maximized() && !entry.enlarged && entry.screen.tree.leaves().length > 1)
                    win.unmaximize();
                this._makeRoom(win, now);
            }
        }
        for (const [win, entry] of this._entries)
            this._keepAbove(win, entry, this._isFloating(win, entry));

        const focused = this._entries.get(global.display.focus_window);
        if (focused?.leaf)
            focused.screen.tree.last = focused.leaf;

        this._placeAll();
        this._highlight.update();
        if (this._refused && this._enabled && isVisible(this._refused))
            this._highlight.flash(this._refused);
        this._refused = null;
        this._queueSettle();
    }

    /**
     * A window that becomes maximized or fullscreen gets a workspace of its own,
     * and stays there when it shrinks. One that opens that way stays where it is.
     */
    _trackBig() {
        for (const [win, entry] of this._entries) {
            if (!entry.ready)
                continue;
            const big = isBig(win);
            const was = entry.big;
            entry.big = big;
            if (was === null || big === was)
                continue;
            entry.enlarged = big;
            if (big && this._enabled && this._settings.get_boolean('isolate-big'))
                this._isolate(win);
        }
    }

    _isolate(win) {
        const from = win.get_workspace();
        if (!from || win.is_on_all_workspaces() || win.window_type !== Meta.WindowType.NORMAL ||
            win.get_transient_for() || win.is_skip_taskbar())
            return;
        const monitor = win.get_monitor();
        const crowded = [...this._entries.keys()].some(other => other !== win &&
            other.window_type === Meta.WindowType.NORMAL && !other.minimized &&
            !other.is_on_all_workspaces() && other.get_workspace() === from &&
            other.get_monitor() === monitor);
        if (!crowded)
            return; // it already has the workspace to itself

        const manager = global.workspace_manager;
        const time = global.display.get_current_time_roundtrip();
        const all = Array.from({length: manager.n_workspaces}, (_, i) => manager.get_workspace_by_index(i));
        let to;
        if (Meta.prefs_get_dynamic_workspaces()) {
            // the shell keeps an empty one at the end, and adds another when it is used
            to = this._isEmpty(all.at(-1)) ? all.at(-1) : manager.append_new_workspace(false, time);
        } else {
            to = [...all.slice(from.index() + 1), ...all].find(ws => this._isEmpty(ws));
        }
        if (!to)
            return; // fixed workspaces, none empty: it stays here

        const focused = win === global.display.focus_window;
        win.change_workspace(to);
        if (focused)
            to.activate_with_focus(win, time); // the view follows it
        if (Meta.prefs_get_dynamic_workspaces())
            manager.reorder_workspace(to, from.index() + 1);
    }

    /**
     * A window just opened or moved next to a maximized one, which would cover it or be covered:
     * the maximized one shrinks. If it is also fullscreen it stays so, and is tiled on leaving.
     */
    _makeRoom(arrived, {workspace, monitor}) {
        for (const win of this._entries.keys()) {
            if (win !== arrived && win.is_maximized() && !win.minimized &&
                win.window_type === Meta.WindowType.NORMAL && win.get_monitor() === monitor &&
                (win.is_on_all_workspaces() ? null : win.get_workspace()) === workspace)
                win.unmaximize();
        }
    }

    /**
     * Mutter pushes a window that does not fit in the new monitor back to the old one,
     * e.g. when only the new one has the panel: it must shrink on the way. The app
     * applies the size later: until then the window is still on the old monitor.
     */
    _moveToMonitor(win, monitor) {
        const area = win.get_work_area_for_monitor(monitor);
        const {width, height} = win.get_frame_rect();
        if (isBig(win) || (width <= area.width && height <= area.height)) {
            win.move_to_monitor(monitor);
            return;
        }
        this._entries.get(win).heading = monitor;
        win.move_resize_frame(true, area.x, area.y,
            Math.min(width, area.width), Math.min(height, area.height));
    }

    _isEmpty(workspace) {
        return !workspace.list_windows().some(w => !w.is_on_all_workspaces());
    }

    /** The only window on its screen, if it should be centered instead of tiled. */
    _isAlone({screen}) {
        return this._settings.get_boolean('center-single') && screen.tree.leaves().length === 1;
    }

    /**
     * Centers a window alone on its screen. The size is its own, up to the app and
     * Mutter: here it only moves.
     */
    _center(win, {leaf: {rect}}) {
        const r = win.get_frame_rect();
        // it fills the screen, or is still shrinking: then 'size-changed' brings us back here
        if (r.width >= rect.width && r.height >= rect.height)
            return;
        const x = rect.x + Math.max(0, Math.round((rect.width - r.width) / 2));
        const y = rect.y + Math.max(0, Math.round((rect.height - r.height) / 2));
        if (r.x !== x || r.y !== y)
            win.move_frame(true, x, y);
    }

    _placeAll(except = null) {
        for (const {tree} of this._screens) {
            for (const {win} of tree.leaves()) {
                const entry = this._entries.get(win);
                const alone = this._isAlone(entry);
                if (!alone)
                    entry.placed = false;
                if (entry.heading !== null && entry.heading !== entry.screen.monitor)
                    continue; // or it would be pulled back to the monitor it is leaving
                // fullscreen or maximized by choice: it keeps its place
                if (win === except || isBig(win))
                    continue;
                if (!alone)
                    this._place(win, entry.leaf.rect);
                else if (!entry.placed)
                    this._center(win, entry);
            }
        }
    }

    _minSize(win, entry) {
        const [known, width, height] = win.get_min_size();
        if (!known)
            return [...entry.observed];
        // the declared minimum may include shadows drawn by the app
        const min = win.client_rect_to_frame_rect(new Mtk.Rectangle({x: 0, y: 0, width, height}));
        return [Math.max(min.width, entry.observed[0]), Math.max(min.height, entry.observed[1])];
    }

    _queueSettle() {
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settleId = 0;
            this._settle();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Many apps declare no minimum size but stay larger than their assigned slot.
     * The first time we retry, the second time we accept the actual size.
     * Others, when just opened, ignore the assigned size and stay smaller, or are
     * centered by Mutter after we unmaximize them: we retry at most MAX_GROW times.
     */
    _settle() {
        if (this._grab)
            return;
        let retry = false, learned = false;
        for (const [win, entry] of this._entries) {
            entry.enlarged = false;
            if (entry.heading !== null) {
                entry.heading = null; // it never got there: tile it where it is
                learned = true;
                continue;
            }
            if (!entry.leaf || this._isAlone(entry) || win.fullscreen || win.get_maximize_flags())
                continue;
            const {rect} = entry.leaf;
            const r = win.get_frame_rect();
            const misplaced = r.x !== rect.x || r.y !== rect.y;
            if (!misplaced && !this._isSmaller(win, rect)) {
                entry.undersized = 0;
            } else if (entry.undersized < MAX_GROW) {
                entry.undersized++;
                retry = true;
            }
            const wide = r.width > rect.width + 2, tall = r.height > rect.height + 2;
            if (!wide && !tall) {
                entry.oversized = 0;
            } else if (++entry.oversized === 1) {
                retry = true;
            } else {
                entry.oversized = 0;
                if (wide)
                    entry.observed[0] = r.width;
                if (tall)
                    entry.observed[1] = r.height;
                learned = true;
            }
        }
        if (learned) {
            this._queueSync();
        } else if (retry) {
            this._placeAll();
            this._queueSettle();
        }
    }

    _layout({tree, monitor}) {
        const gap = this._settings.get_int('gap');
        const area = tree.leaves()[0].win.get_work_area_for_monitor(monitor);
        tree.layout({
            x: area.x + gap, y: area.y + gap,
            width: area.width - 2 * gap, height: area.height - 2 * gap,
        }, gap);
    }

    _place(win, rect) {
        const unmaximized = win.get_maximize_flags() !== 0; // e.g. half-tiled by GNOME
        if (unmaximized)
            win.unmaximize();
        // the app shrinks later: until then the size we read is the old one
        const r = win.get_frame_rect();
        if (unmaximized || r.x !== rect.x || r.y !== rect.y || r.width !== rect.width || r.height !== rect.height)
            win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
    }

    _focusChanged() {
        const win = global.display.focus_window;
        const entry = this._entries.get(win);
        this._highlight.watch(entry ? win : null);
        if (entry?.leaf)
            entry.screen.tree.last = entry.leaf;
    }

    // --- mouse ---

    _grabBegin(win, op) {
        const entry = this._entries.get(win);
        const moving = MOVE_OPS.includes(op);
        // floating windows matter only when dragged: they can be maximized at the top edge
        if (!this._enabled || !entry || !(entry.leaf || moving))
            return;
        this._releaseGrab();
        const mouse = moving && op !== Meta.GrabOp.KEYBOARD_MOVING;
        this._grab = {
            win, moving, mouse,
            rect: box(win.get_frame_rect()),
            undo: moving ? null : entry.screen.tree.snapshot(),
            sizeId: moving ? 0 : win.connect('size-changed', () => this._queueLiveResize()),
            liveId: 0,
            // the window stops below the panel: past that point only the pointer moves
            watchId: moving ? GLib.timeout_add(GLib.PRIORITY_DEFAULT, POINTER_MS, () => {
                this._updatePreview();
                return GLib.SOURCE_CONTINUE;
            }) : 0,
        };
    }

    _releaseGrab() {
        const grab = this._grab;
        this._grab = null;
        if (grab?.watchId)
            GLib.source_remove(grab.watchId);
        if (grab?.sizeId)
            grab.win.disconnect(grab.sizeId);
        if (grab?.liveId)
            GLib.source_remove(grab.liveId);
    }

    _grabEnd() {
        const grab = this._grab;
        const entry = this._entries.get(grab?.win);
        // button still pressed: cancelled with Esc, not dropped
        const cancelled = (global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        const top = cancelled ? null : this._topEdge();
        if (entry && top) {
            if (grab.win.get_monitor() !== top.monitor)
                grab.win.move_to_monitor(top.monitor);
            grab.win.maximize();
        } else if (entry?.leaf) {
            const {screen} = entry;
            if (grab.moving)
                this._dropAtPointer(entry);
            else
                this._applyResize(grab, entry);
            if (entry.screen === screen && this._isAlone(entry))
                entry.placed = true;
        }
        this._releaseGrab();
        this._preview.hide();
        this._queueSync();
    }

    /** Adapts the neighbors while an edge is dragged, once per main loop cycle. */
    _queueLiveResize() {
        const grab = this._grab;
        if (!grab || grab.liveId)
            return;
        grab.liveId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            grab.liveId = 0;
            const entry = this._entries.get(grab.win);
            if (entry?.leaf && this._applyResize(grab, entry))
                this._placeAll(grab.win);
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Recomputes the sizes, always starting from those at the start of the drag. */
    _applyResize(grab, {leaf, screen}) {
        if (!grab.undo)
            return false;
        grab.undo();
        const a = grab.rect, b = grab.win.get_frame_rect();
        const edges = [
            [false, false, a.x - b.x], [false, true, b.x + b.width - a.x - a.width],
            [true, false, a.y - b.y], [true, true, b.y + b.height - a.y - a.height],
        ];
        for (const [vertical, forward, px] of edges) {
            if (px)
                screen.tree.resizeEdge(leaf, vertical, forward, px);
        }
        this._layout(screen);
        return true;
    }

    /**
     * Like GNOME, dragging to the top edge maximizes. Its own version is off because
     * the same setting also snaps to the sides, where tiling has its own rules.
     */
    _topEdge() {
        if (!this._grab?.mouse || !this._grab.win.can_maximize())
            return null;
        const [x, y] = global.get_pointer();
        const monitor = Main.layoutManager.monitors.find(m => contains(m, x, y));
        if (!monitor)
            return null;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        return y <= area.y ? {monitor: monitor.index, area} : null;
    }

    /** Tiled window under the pointer and the side to drop on. */
    _dropTarget(dragged) {
        const [x, y] = global.get_pointer();
        for (const entry of this._entries.values()) {
            const {leaf} = entry;
            if (entry !== dragged && leaf?.rect && contains(leaf.rect, x, y) &&
                isVisible(leaf.win))
                return {entry, side: dropSide(leaf.rect, x, y)};
        }
        return null;
    }

    _updatePreview() {
        if (!this._grab?.moving)
            return;
        const top = this._topEdge();
        if (top) {
            this._preview.set_position(top.area.x, top.area.y);
            this._preview.set_size(top.area.width, top.area.height);
            this._preview.show();
            return;
        }
        const dragged = this._entries.get(this._grab.win);
        const target = dragged?.leaf ? this._dropTarget(dragged) : null;
        this._preview.visible = !!target;
        if (!target)
            return;
        const r = {...target.entry.leaf.rect};
        if (target.side) {
            const [pos, len] = target.side.vertical ? ['y', 'height'] : ['x', 'width'];
            const half = Math.round(r[len] / 2);
            if (target.side.forward)
                r[pos] += r[len] - half;
            r[len] = half;
        }
        this._preview.set_position(r.x, r.y);
        this._preview.set_size(r.width, r.height);
    }

    _dropAtPointer(entry) {
        const target = this._dropTarget(entry);
        if (!target)
            return;
        const {entry: {leaf, screen}, side} = target;
        const moved = entry.screen !== screen;
        const trees = [entry.screen.tree, screen.tree];
        const undo = trees.map(tree => tree.snapshot());
        const fitted = trees.every(tree => tree.fits());
        if (side) {
            if (moved)
                entry.screen.tree.remove(entry.leaf);
            screen.tree.insertBeside(entry.leaf, leaf, side.vertical, side.forward);
        } else {
            swap(entry.leaf, leaf);
        }
        if (fitted && !trees.every(tree => tree.fits())) {
            undo.forEach(fn => fn()); // they would not fit: it goes back to its place
            this._refuse(entry.leaf.win);
            return;
        }
        if (!side)
            target.entry.screen = entry.screen;
        if (moved) {
            const from = entry.screen;
            entry.screen = screen;
            this._moveToMonitor(entry.leaf.win, screen.monitor);
            if (!side)
                this._moveToMonitor(leaf.win, from.monitor);
        }
    }
}
