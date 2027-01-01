// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Tree, dropSide, swap} from './tree.js';

const RESIZE_STEP = 60;
const MAX_GROW = 2; // then accept that the app stays smaller than its slot
const SETTLE_MS = 500; // time given to apps to resize
const POINTER_MS = 30; // how often the pointer is checked while dragging
const FLASH_MS = 300; // how long the flash lasts when a command is refused
const WINDOW_RADIUS = 12; // corner radius of GNOME windows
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

/**
 * Signals never change the layout: they only request a _sync(), which compares
 * the live windows with the trees (one per workspace and monitor) and realigns them.
 */
export class WindowManager {
    constructor(settings) {
        this._settings = settings;
        this._entries = new Map(); // MetaWindow -> {leaf, screen, ready, fresh, floating, saved, ids}
        this._screens = []; // {workspace, monitor, tree}
        this._grab = null;
        this._syncId = 0;
        this._settleId = 0;
        this._order = 0;

        this._border = new St.Widget({style_class: 'boring-tiling-focus', visible: false});
        global.window_group.add_child(this._border);
        this._preview = new St.Widget({style_class: 'boring-tiling-preview', visible: false});
        Main.uiGroup.add_child(this._preview);
        this._flash = new St.Widget({style_class: 'boring-tiling-refused', visible: false});
        global.window_group.add_child(this._flash);
        this._flashId = 0;
        this._refused = null; // window to flash at the next _sync()
        this._vacated = null; // origin of a window closed in its own workspace
        this._focused = null; // highlighted window
        this._focusedIds = [];

        const sync = () => this._queueSync();
        this._signals = [
            [global.display, 'window-created', (_d, win) => this._track(win, false)],
            [global.display, 'window-entered-monitor', sync],
            [global.display, 'workareas-changed', sync],
            [global.display, 'notify::focus-window', () => this._focusChanged()],
            [global.display, 'restacked', () => this._updateBorder()],
            [global.display, 'grab-op-begin', (_d, win, op) => this._grabBegin(win, op)],
            [global.display, 'grab-op-end', () => this._grabEnd()],
            [settings, 'changed::enabled', sync],
            [settings, 'changed::gap', sync],
            [settings, 'changed::center-single', sync],
            [settings, 'changed::overflow', sync],
            [settings, 'changed::max-windows', sync],
            [settings, 'changed::isolate-big', sync],
            [settings, 'changed::floating-apps', sync],
            [settings, 'changed::border', () => this._updateBorder()],
            [settings, 'changed::floating-border', () => this._updateBorder()],
            [settings, 'changed::border-width', () => this._updateBorder()],
        ].map(([obj, name, fn]) => [obj, obj.connect(name, fn)]);

        global.get_window_actors().forEach(a => this._track(a.meta_window, true));
        this._focusChanged();
    }

    destroy() {
        this._signals.forEach(([obj, id]) => obj.disconnect(id));
        for (const [win, entry] of [...this._entries]) {
            this._keepAbove(win, entry, false);
            this._restore(win, entry);
            this._untrack(win);
        }
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._hideFlash();
        this._releaseGrab();
        this._watchFocused(null);
        this._border.destroy();
        this._flash.destroy();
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
            this._release(win, entry);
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
            saved: null, // floating position, kept while it is in the grid
            homeless: false, // should be tiled but there is no room
            order: 0, // insertion order
            observed: [0, 0], // sizes below which the app refused to shrink
            oversized: 0,
            undersized: 0, // attempts to make it fill its assigned slot, or go there
            alone: null, // where the user put the window when it is alone
            ready, // false until the window has drawn something
            fresh: true, // the first insertion removes maximization
            stale: false, // just unmaximized: the size we read is not reliable
            raised: false, // kept above the others by us
            big: null, // was it maximized or fullscreen at the last _sync()? null = never seen
            enlarged: false, // became big just now: it may still have to reach its monitor
            origin: null, // where it was before getting its own workspace: {from, to, monitor, restore}
            postponed: false, // must be unmaximized once it is no longer fullscreen
            released: null, // where it should be after floating from maximized, until _settle()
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
        this._vacated = entry.origin ?? this._vacated;
        entry.ids.forEach(([obj, id]) => obj.disconnect(id));
        this._drop(entry);
        if (this._grab?.win === win) {
            this._releaseGrab();
            this._preview.hide();
        }
        if (this._focused === win)
            this._watchFocused(null);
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
        entry.leaf = entry.screen = entry.alone = null;
    }

    /** Puts the window back where it was when floating, but on its current monitor. */
    _release(win, entry) {
        const {saved} = entry;
        entry.saved = null;
        if (!saved)
            return;
        const area = win.get_work_area_current_monitor();
        if (!contains(area, saved.x + saved.width / 2, saved.y + saved.height / 2)) {
            saved.x = area.x + Math.max(0, Math.round((area.width - saved.width) / 2));
            saved.y = area.y + Math.max(0, Math.round((area.height - saved.height) / 2));
        }
        if (win.get_maximize_flags())
            entry.released = saved; // the app may ignore the size while it unmaximizes
        this._place(win, saved);
    }

    /** Tiling is turning off: the window floats again. */
    _restore(win, entry) {
        const tiled = entry.leaf || win.minimized;
        this._drop(entry);
        if (tiled && !win.fullscreen && !win.is_maximized())
            this._release(win, entry);
    }

    /** It went below the size we thought was its minimum: the app was just slow. */
    _forgetObserved(win, entry) {
        const {width, height} = win.get_frame_rect();
        if (width < entry.observed[0] - 2 || height < entry.observed[1] - 2) {
            entry.observed = [0, 0];
            this._queueSync();
        }
        // a newly opened window may go back to its own saved size (e.g. Files)
        if (entry.leaf && entry.undersized < MAX_GROW && this._isSmaller(win, this._rectFor(entry)))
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
    _targetFor(win, entry, ready = entry.ready) {
        if (!this._enabled || !ready || win.minimized || this._isDetached(win, entry))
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

        if (!this._enabled)
            this._entries.forEach((entry, win) => this._restore(win, entry));

        for (const [win, entry] of this._entries) {
            if (entry.heading === win.get_monitor())
                entry.heading = null;
        }
        this._trackBig();
        this._leaveVacated();
        if (this._enabled && this._settings.get_boolean('overflow'))
            this._overflow();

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
            else if (this._isDetached(win, entry) && !win.fullscreen && !win.is_maximized())
                this._release(win, entry); // detached along with the rest of the app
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
                if (win.get_maximize_flags()) {
                    win.unmaximize();
                    entry.stale = true;
                }
            }
            const screen = this._screenFor(target);
            const leaf = screen.tree.insert(win, this._minSize(win, entry));
            if (leaf) {
                entry.saved ??= box(win.get_frame_rect());
                Object.assign(entry, {leaf, screen, order: ++this._order, oversized: 0, undersized: 0});
                this._layout(screen);
            } else {
                entry.homeless = true;
                this._release(win, entry);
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
                if (!entry.enlarged && entry.screen.tree.leaves().length > 1)
                    this._shrink(win, entry);
                this._makeRoom(win, now);
            }
            if (entry.postponed && !win.fullscreen) {
                entry.postponed = false;
                if (entry.leaf && entry.screen.tree.leaves().length > 1)
                    this._shrink(win, entry);
            }
        }
        for (const [win, entry] of this._entries)
            this._keepAbove(win, entry, this._isFloating(win, entry));

        const focused = this._entries.get(global.display.focus_window);
        if (focused?.leaf)
            focused.screen.tree.last = focused.leaf;

        this._placeAll();
        this._updateBorder();
        this._showFlash();
        this._queueSettle();
    }

    /**
     * A window that becomes maximized or fullscreen gets a workspace of its own,
     * and goes back when it shrinks. One that opens that way stays where it is.
     */
    _trackBig() {
        for (const [win, entry] of this._entries) {
            if (!entry.ready)
                continue;
            const big = win.fullscreen || win.is_maximized();
            const was = entry.big;
            entry.big = big;
            if (was === null || big === was)
                continue;
            entry.enlarged = big; // until _settle()
            if (!big)
                this._bringBack(win, entry);
            else if (this._enabled && this._settings.get_boolean('isolate-big'))
                this._isolate(win, entry);
        }
    }

    _isolate(win, entry) {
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

        const restore = entry.leaf ? this._remember(entry) : null;
        this._changeWorkspace(win, to, time);
        if (Meta.prefs_get_dynamic_workspaces())
            manager.reorder_workspace(to, from.index() + 1);
        entry.origin = {from, to, monitor, restore};
    }

    /**
     * A window just opened or moved next to a maximized one, which would cover it or be covered:
     * the maximized one shrinks and stays here. Fullscreen ones are left alone until they
     * leave fullscreen.
     */
    _makeRoom(arrived, {workspace, monitor}) {
        for (const [win, entry] of this._entries) {
            if (win === arrived || win.minimized ||
                win.window_type !== Meta.WindowType.NORMAL || win.get_monitor() !== monitor ||
                (win.is_on_all_workspaces() ? null : win.get_workspace()) !== workspace)
                continue;
            this._shrink(win, entry);
        }
    }

    /** Unmaximizes the window without sending it back to where it was before. */
    _shrink(win, entry) {
        if (!win.is_maximized())
            return;
        if (win.fullscreen) {
            entry.postponed = true;
            return;
        }
        entry.origin = null; // or _bringBack() would move it away
        win.unmaximize();
        entry.stale = true;
    }

    _bringBack(win, entry) {
        const {origin} = entry;
        entry.origin = null;
        // moved elsewhere by the user, or its old workspace is gone: it stays here
        if (!origin || !this._enabled || win.is_on_all_workspaces() ||
            win.get_workspace() !== origin.to || win.get_monitor() !== origin.monitor ||
            !this._exists(origin.from))
            return;
        this._drop(entry);
        this._changeWorkspace(win, origin.from, global.display.get_current_time_roundtrip());
        if (!win.minimized)
            origin.restore?.();
    }

    /** A window was closed in the workspace it had been given: the view goes back. */
    _leaveVacated() {
        const origin = this._vacated;
        this._vacated = null;
        if (origin && this._enabled && this._exists(origin.to) && origin.to.active &&
            this._isEmpty(origin.to) && this._exists(origin.from))
            origin.from.activate(global.display.get_current_time_roundtrip());
    }

    /**
     * Mutter pushes a window that does not fit in the new monitor back to the old one,
     * e.g. when only the new one has the panel: it must shrink on the way. The app
     * applies the size later: until then the window is still on the old monitor.
     */
    _moveToMonitor(win, monitor) {
        const area = win.get_work_area_for_monitor(monitor);
        const {width, height} = win.get_frame_rect();
        if (win.fullscreen || win.is_maximized() || (width <= area.width && height <= area.height)) {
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

    _exists(workspace) {
        const manager = global.workspace_manager;
        for (let i = 0; i < manager.n_workspaces; i++) {
            if (manager.get_workspace_by_index(i) === workspace)
                return true;
        }
        return false;
    }

    /** Moves the window; if it is the focused one, the view follows it. */
    _changeWorkspace(win, workspace, time) {
        const focused = win === global.display.focus_window;
        win.change_workspace(workspace);
        if (focused)
            workspace.activate_with_focus(win, time);
    }

    /**
     * Takes the window out of its tree. The returned function puts it back in the
     * same place, unless the others have changed in the meantime.
     */
    _remember(entry) {
        const {leaf, screen} = entry;
        const {tree} = screen;
        const undo = tree.snapshot();
        this._drop(entry);
        const rects = () => tree.leaves().map(l => ({...l.rect}));
        const others = tree.leaves();
        if (!others.length)
            return null;
        this._layout(screen);
        const before = JSON.stringify(rects());
        return () => {
            const now = tree.leaves();
            if (!this._screens.includes(screen) || now.length !== others.length ||
                now.some((l, i) => l !== others[i]) || JSON.stringify(rects()) !== before)
                return;
            undo();
            Object.assign(entry, {leaf, screen, order: ++this._order, oversized: 0, undersized: 0});
        };
    }

    /**
     * Beyond 'max-windows' windows, moves the latest arrivals to the first later
     * workspace with room. Windows floating for lack of space count too.
     */
    _overflow() {
        const groups = new Map(); // workspace -> monitor -> [{win, order}]
        const group = (workspace, monitor) => {
            if (!groups.has(workspace))
                groups.set(workspace, new Map());
            const monitors = groups.get(workspace);
            if (!monitors.has(monitor))
                monitors.set(monitor, []);
            return monitors.get(monitor);
        };
        for (const [win, entry] of this._entries) {
            // on a hidden workspace the first frame never comes: waiting for it would
            // leave behind windows opened while the view is moving
            const ready = entry.ready || win.get_workspace()?.active === false;
            const target = this._targetFor(win, entry, ready);
            if (!target?.workspace || entry.heading !== null)
                continue; // monitor without its own workspaces: nowhere to move it
            const {workspace, monitor} = target;
            const settled = entry.screen?.workspace === workspace && entry.screen.monitor === monitor;
            group(workspace, monitor).push({win, order: settled ? entry.order : Number.MAX_VALUE});
        }

        const max = this._settings.get_int('max-windows');
        // workspaces given to a maximized window: nothing else goes there
        const reserved = new Set([...this._entries.values()].map(e => e.origin?.to));
        // nor where a window is maximized or fullscreen: it would have to shrink
        const hasBig = wins => wins.some(({win}) => !this._entries.get(win).fresh &&
            (win.fullscreen || win.is_maximized()));
        const manager = global.workspace_manager;
        const time = global.display.get_current_time_roundtrip();
        for (const [workspace, monitors] of [...groups]) {
            for (const [monitor, wins] of [...monitors]) {
                wins.sort((a, b) => a.order - b.order);
                for (const item of wins.splice(max)) {
                    let next = null;
                    for (let i = workspace.index() + 1; i < manager.n_workspaces && !next; i++) {
                        const other = manager.get_workspace_by_index(i);
                        const there = group(other, monitor);
                        if (!reserved.has(other) && there.length < max && !hasBig(there))
                            next = other;
                    }
                    if (!next && Meta.prefs_get_dynamic_workspaces())
                        next = manager.append_new_workspace(false, time);
                    if (!next)
                        break; // fixed workspaces, all full: they stay here
                    group(next, monitor).push(item);
                    this._changeWorkspace(item.win, next, time);
                }
            }
        }
    }

    /** The only window on its screen, if it should be centered instead of tiled. */
    _isAlone({screen}) {
        return this._settings.get_boolean('center-single') && screen.tree.leaves().length === 1;
    }

    /**
     * Actual position: normally the one in the grid. `leaf.rect` always remains
     * the grid one, which is needed to insert the next window.
     */
    _rectFor(entry) {
        const {rect} = entry.leaf;
        if (!this._isAlone(entry)) {
            entry.alone = null;
            return rect;
        }
        if (entry.alone)
            return entry.alone;
        const width = Math.min(entry.saved.width, rect.width);
        const height = Math.min(entry.saved.height, rect.height);
        return {
            x: rect.x + Math.round((rect.width - width) / 2),
            y: rect.y + Math.round((rect.height - height) / 2),
            width, height,
        };
    }

    _placeAll(except = null) {
        for (const {tree} of this._screens) {
            for (const {win} of tree.leaves()) {
                const entry = this._entries.get(win);
                const rect = this._rectFor(entry);
                if (entry.heading !== null && entry.heading !== entry.screen.monitor)
                    continue; // or it would be pulled back to the monitor it is leaving
                // fullscreen or maximized by choice: it keeps its place
                if (win !== except && !win.fullscreen && !win.is_maximized()) {
                    this._place(win, rect, entry.stale);
                    entry.stale = false;
                }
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
            if (entry.enlarged && entry.origin)
                entry.origin.monitor = win.get_monitor(); // now it has reached it
            entry.enlarged = false;
            const {released} = entry;
            entry.released = null;
            if (released && !entry.leaf && !win.minimized && !win.fullscreen && !win.get_maximize_flags())
                this._place(win, released);
            if (entry.heading !== null) {
                entry.heading = null; // it never got there: tile it where it is
                learned = true;
                continue;
            }
            const rect = entry.leaf && this._rectFor(entry);
            if (!rect || win.fullscreen || win.get_maximize_flags())
                continue;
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

    /**
     * Mutter maximizes on its own windows that open almost as large as the screen,
     * and shrinks them when unmaximized. The app applies this later: until then we
     * read the old size, and even if it matches `rect` it must be set anyway.
     */
    _place(win, rect, force = false) {
        if (!rect)
            return;
        if (win.get_maximize_flags()) { // e.g. a window half-tiled by GNOME
            win.unmaximize();
            force = true;
        }
        const r = win.get_frame_rect();
        if (force || r.x !== rect.x || r.y !== rect.y || r.width !== rect.width || r.height !== rect.height)
            win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
    }

    _focusChanged() {
        const win = global.display.focus_window;
        const entry = this._entries.get(win);
        this._watchFocused(entry ? win : null);
        if (entry?.leaf)
            entry.screen.tree.last = entry.leaf;
    }

    // --- highlighting ---

    _watchFocused(win) {
        this._focusedIds.forEach(id => this._focused.disconnect(id));
        this._focused = win;
        this._focusedIds = win ? ['size-changed', 'position-changed'].map(
            name => win.connect(name, () => {
                this._updateBorder();
                this._updatePreview();
            })) : [];
        this._updateBorder();
    }

    _isFocusedFloating() {
        return !!this._focused && !this._entries.get(this._focused)?.leaf;
    }

    _updateStyle() {
        this._borderWidth = this._settings.get_int('border-width');
        const style = `border-width: ${this._borderWidth}px; ` +
            `border-radius: ${WINDOW_RADIUS + this._borderWidth}px;`;
        if (this._border.style !== style)
            this._border.style = style;
    }

    _updateBorder() {
        this._updateStyle();
        const win = this._focused;
        const actor = win?.get_compositor_private();
        const visible = !!actor && this._settings.get_boolean('border') && this._borderWidth > 0 && this._enabled && !win.minimized && !win.fullscreen &&
            !win.is_maximized() && win.showing_on_its_workspace() &&
            win.window_type !== Meta.WindowType.DESKTOP &&
            (this._settings.get_boolean('floating-border') || !this._isFocusedFloating());
        this._border.visible = visible;
        if (!visible)
            return;
        const r = win.get_frame_rect();
        const width = this._borderWidth;
        this._border.set_position(r.x - width, r.y - width);
        this._border.set_size(r.width + 2 * width, r.height + 2 * width);
        if (actor.get_parent() === global.window_group)
            global.window_group.set_child_above_sibling(this._border, actor);
    }

    /**
     * Red flash on the window whose command was refused. It is not an animation,
     * so it is visible even with GNOME animations turned off.
     */
    _showFlash() {
        const win = this._refused;
        this._refused = null;
        if (!win || !this._enabled || !isVisible(win))
            return;
        this._hideFlash();
        const r = win.get_frame_rect();
        this._flash.set_position(r.x, r.y);
        this._flash.set_size(r.width, r.height);
        global.window_group.set_child_above_sibling(this._flash, null);
        this._flash.show();
        this._flashId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FLASH_MS, () => {
            this._flashId = 0;
            this._flash.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideFlash() {
        if (this._flashId)
            GLib.source_remove(this._flashId);
        this._flashId = 0;
        this._flash.hide();
    }

    // --- mouse ---

    _grabBegin(win, op) {
        const entry = this._entries.get(win);
        const moving = MOVE_OPS.includes(op);
        // floating windows matter only when dragged: they can be maximized at the top edge
        if (!this._enabled || !entry || !(entry.leaf || moving))
            return;
        entry.released = null; // the user decides where it goes
        this._releaseGrab();
        const mouse = moving && op !== Meta.GrabOp.KEYBOARD_MOVING;
        this._grab = {
            win, moving, mouse,
            rect: box(win.get_frame_rect()),
            undo: moving ? null : entry.screen.tree.snapshot(),
            sizeId: moving ? 0 : win.connect('size-changed', () => this._queueLiveResize()),
            liveId: 0,
            // the window stops below the panel: past that point only the pointer moves
            watchId: mouse ? GLib.timeout_add(GLib.PRIORITY_DEFAULT, POINTER_MS, () => {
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
                entry.alone = box(grab.win.get_frame_rect());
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
