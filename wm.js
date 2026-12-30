// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Tree, dropSide, swap} from './tree.js';

const RESIZE_STEP = 60;
const MAX_GROW = 2; // poi si accetta che l'app resti più piccola del suo posto
const SETTLE_MS = 500; // tempo dato alle app per ridimensionarsi
const FLASH_MS = 300; // durata del lampo quando un comando è rifiutato
const WINDOW_RADIUS = 12; // angoli delle finestre GNOME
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
// showing_on_its_workspace() da sola è vera anche per le finestre degli altri workspace
const isVisible = win => win.showing_on_its_workspace() &&
    win.located_on_workspace(global.workspace_manager.get_active_workspace());

/**
 * I segnali non modificano il layout: chiedono solo un _sync(), che confronta
 * le finestre vive con gli alberi (uno per workspace e monitor) e li riallinea.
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
        this._refused = null; // finestra da far lampeggiare al prossimo _sync()
        this._focused = null; // finestra evidenziata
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

    // --- comandi ---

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

        // la più vicina in quella direzione; a parità, la più allineata
        let best = null, bestScore = Infinity;
        for (const [other, {leaf, raised}] of this._entries) {
            if (other === win || !(leaf || raised) || !isVisible(other))
                continue;
            const r = leaf?.rect ?? other.get_frame_rect();
            const [a, b] = forward ? [from, r] : [r, from];
            const dist = center(b, pos, len) - center(a, pos, len);
            // tra affiancate non basta il centro: deve stare tutta oltre il bordo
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
            win.move_to_monitor(monitor);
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

    /** Sgancia o riaggancia tutta l'app; dialoghi e simili solo per sé. */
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

    // --- finestre ---

    get _enabled() {
        return this._settings.get_boolean('enabled');
    }

    /** Esegue un comando sulla finestra attiva; `fn` restituisce false se non ha effetto. */
    _withFocused(fn) {
        const win = global.display.focus_window;
        const entry = this._entries.get(win);
        if (!entry || !this._enabled || this._grab)
            return;
        if (!entry.leaf) {
            this._refuse(win); // libera: non ha un posto nella griglia
            return;
        }
        const {tree} = entry.screen;
        const fitted = tree.fits();
        const undo = tree.snapshot();
        const done = fn(entry.leaf, tree, win);
        const cramped = fitted && !tree.fits();
        if (cramped)
            undo(); // non ci starebbero: meglio non fare nulla
        if (!done || cramped)
            this._refuse(win);
        this._queueSync();
    }

    /** Segnala che il comando non è possibile, quando la finestra è al suo posto. */
    _refuse(win) {
        this._refused = win;
        this._queueSync();
    }

    _track(win, ready) {
        if (this._entries.has(win) || win.is_override_redirect())
            return;
        const entry = {
            leaf: null, screen: null,
            saved: null, // posizione da libera, mentre è nella griglia
            homeless: false, // andrebbe affiancata ma non c'è spazio
            order: 0, // ordine di inserimento
            observed: [0, 0], // misure sotto cui l'app si è rifiutata di scendere
            oversized: 0,
            undersized: 0, // tentativi di farle riempire il posto assegnato
            alone: null, // dove l'utente ha messo la finestra quando è sola
            ready, // false finché la finestra non ha disegnato qualcosa
            fresh: true, // al primo inserimento si toglie la massimizzazione
            stale: false, // appena smassimizzata: la misura letta non è attendibile
            raised: false, // tenuta sopra le altre da noi
            floating: null, // scelta per questa sola finestra; null = come la sua app
            ids: [],
        };
        this._entries.set(win, entry);

        const sync = () => this._queueSync();
        const on = (obj, name, fn) => entry.ids.push([obj, obj.connect(name, fn)]);
        // Da qui in poi la finestra non va più toccata: spostarla mentre Mutter
        // la distrugge manda in segfault l'intera shell.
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
        if (this._focused === win)
            this._watchFocused(null);
        if (this._refused === win)
            this._refused = null;
        this._queueSync();
    }

    _drop(entry) {
        // la fotografia del ridimensionamento conterrebbe una finestra che non c'è più
        if (this._grab)
            this._grab.undo = null;
        if (entry.leaf)
            entry.screen.tree.remove(entry.leaf);
        entry.leaf = entry.screen = entry.alone = null;
    }

    /** Riporta la finestra dov'era da libera, ma sul monitor in cui si trova ora. */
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
        this._place(win, saved);
    }

    /** Il tiling si spegne: la finestra torna libera. */
    _restore(win, entry) {
        const tiled = entry.leaf || win.minimized;
        this._drop(entry);
        if (tiled && !win.fullscreen && !win.is_maximized())
            this._release(win, entry);
    }

    /** È scesa sotto la misura che credevamo minima: l'app era solo lenta. */
    _forgetObserved(win, entry) {
        const {width, height} = win.get_frame_rect();
        if (width < entry.observed[0] - 2 || height < entry.observed[1] - 2) {
            entry.observed = [0, 0];
            this._queueSync();
        }
        // appena aperta può tornare alla misura che aveva salvato (es. File)
        if (entry.leaf && entry.undersized < MAX_GROW && this._isSmaller(win, this._rectFor(entry)))
            this._queueSettle();
    }

    _isSmaller(win, rect) {
        const {width, height} = win.get_frame_rect();
        return width < rect.width - 2 || height < rect.height - 2;
    }

    /** Una finestra libera resta sopra la griglia, o sparirebbe al primo clic. */
    _keepAbove(win, entry, above) {
        if (above && !entry.raised && !win.is_above()) {
            entry.raised = true;
            win.make_above();
        } else if (!above && entry.raised) {
            entry.raised = false;
            win.unmake_above();
            // resterebbe comunque in cima, coprendo la finestra in uso (es. le preferenze)
            const focused = global.display.focus_window;
            if (focused !== win)
                focused?.raise();
        }
    }

    /** Identifica l'app anche dopo un riavvio; null se non si dichiara. */
    _appId(win) {
        return win.get_sandboxed_app_id() || win.get_wm_class() || null;
    }

    /** Sganciata dall'utente: resta fuori dalla griglia finché non la riaggancia. */
    _isDetached(win, entry) {
        return entry.floating ?? this._settings.get_strv('floating-apps').includes(this._appId(win));
    }

    /** Dialoghi, finestre a dimensione fissa o in primo piano: libere da sole. */
    _isSpecial(win, entry) {
        const big = win.fullscreen || win.get_maximize_flags() !== 0;
        return !!win.get_transient_for() || win.is_skip_taskbar() ||
            (win.is_above() && !entry.raised) || (!big && !win.allows_resize());
    }

    /** Va tenuta sopra la griglia? */
    _isFloating(win, entry) {
        if (!this._enabled || !entry.ready || win.window_type !== Meta.WindowType.NORMAL)
            return false;
        return entry.homeless || (this._isDetached(win, entry) &&
            (entry.floating === true || !this._isSpecial(win, entry)));
    }

    /** Dove va affiancata la finestra, o null se deve restare libera. */
    _targetFor(win, entry, ready = entry.ready) {
        if (!this._enabled || !ready || win.minimized || this._isDetached(win, entry))
            return null;
        const monitor = win.get_monitor();
        if (monitor < 0 || win.window_type !== Meta.WindowType.NORMAL)
            return null;
        // Con "workspace solo sul primario" le finestre degli altri monitor
        // risultano su tutti i workspace: lì l'albero è unico.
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
            return; // si riallinea a fine trascinamento

        if (!this._enabled)
            this._entries.forEach((entry, win) => this._restore(win, entry));

        if (this._enabled && this._settings.get_boolean('overflow'))
            this._overflow();

        // 1. toglie le finestre che non stanno più al loro posto
        const waiting = [];
        for (const [win, entry] of this._entries) {
            const target = this._targetFor(win, entry);
            const {screen} = entry;
            entry.homeless = false;
            if (target && screen?.workspace === target.workspace && screen.monitor === target.monitor) {
                entry.leaf.min = this._minSize(win, entry);
                continue;
            }
            this._drop(entry);
            if (target)
                waiting.push([win, entry, target]);
            else if (this._isDetached(win, entry) && !win.fullscreen && !win.is_maximized())
                this._release(win, entry); // sganciata insieme al resto dell'app
        }
        this._screens = this._screens.filter(s => s.tree.leaves().length);
        this._screens.forEach(s => this._layout(s));

        // 2. se non ci stanno tutte, cerca un altro posto alle ultime arrivate
        for (const screen of this._screens) {
            while (!screen.tree.fits()) {
                const [win, entry] = [...this._entries].filter(([, e]) => e.screen === screen)
                    .reduce((a, b) => (b[1].order > a[1].order ? b : a));
                this._drop(entry);
                this._layout(screen);
                waiting.push([win, entry, screen]);
            }
        }

        // 3. inserisce le nuove; chi non trova posto resta libera e riprova dopo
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
     * Oltre 'max-windows' finestre, sposta le ultime arrivate nel primo workspace
     * successivo che ha posto. Contano anche quelle libere per mancanza di spazio.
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
            // su un workspace nascosto il primo fotogramma non arriva: aspettarlo
            // lascerebbe indietro le finestre aperte mentre la vista si sposta
            const ready = entry.ready || win.get_workspace()?.active === false;
            const target = this._targetFor(win, entry, ready);
            if (!target?.workspace)
                continue; // monitor senza workspace propri: non c'è dove spostarla
            const {workspace, monitor} = target;
            const settled = entry.screen?.workspace === workspace && entry.screen.monitor === monitor;
            group(workspace, monitor).push({win, order: settled ? entry.order : Number.MAX_VALUE});
        }

        const max = this._settings.get_int('max-windows');
        const manager = global.workspace_manager;
        const time = global.display.get_current_time_roundtrip();
        const focused = global.display.focus_window;
        for (const [workspace, monitors] of [...groups]) {
            for (const [monitor, wins] of [...monitors]) {
                wins.sort((a, b) => a.order - b.order);
                for (const item of wins.splice(max)) {
                    let next = null;
                    for (let i = workspace.index() + 1; i < manager.n_workspaces && !next; i++) {
                        const other = manager.get_workspace_by_index(i);
                        if (group(other, monitor).length < max)
                            next = other;
                    }
                    if (!next && Meta.prefs_get_dynamic_workspaces())
                        next = manager.append_new_workspace(false, time);
                    if (!next)
                        break; // workspace fissi e tutti pieni: restano qui
                    group(next, monitor).push(item);
                    item.win.change_workspace(next);
                    if (item.win === focused)
                        next.activate_with_focus(item.win, time);
                }
            }
        }
    }

    /** L'unica finestra del suo schermo, se va centrata invece che affiancata. */
    _isAlone({screen}) {
        return this._settings.get_boolean('center-single') && screen.tree.leaves().length === 1;
    }

    /**
     * Posizione effettiva: di norma quella nella griglia. `leaf.rect` resta
     * comunque quella della griglia, che serve a inserire la finestra successiva.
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
                // a schermo intero o massimizzata per scelta: conserva il suo posto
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
        // il minimo dichiarato può comprendere le ombre disegnate dall'app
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
     * Molte app non dichiarano una misura minima ma restano più grandi del posto
     * assegnato. Al primo caso si riprova, al secondo si prende atto della misura.
     * Altre, appena aperte, ignorano la misura assegnata e restano più piccole:
     * si riprova al massimo MAX_GROW volte.
     */
    _settle() {
        if (this._grab)
            return;
        let retry = false, learned = false;
        for (const [win, entry] of this._entries) {
            const rect = entry.leaf && this._rectFor(entry);
            if (!rect || win.fullscreen || win.get_maximize_flags())
                continue;
            if (!this._isSmaller(win, rect)) {
                entry.undersized = 0;
            } else if (entry.undersized < MAX_GROW) {
                entry.undersized++;
                retry = true;
            }
            const r = win.get_frame_rect();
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
     * Mutter massimizza da solo le finestre che aprono grandi quasi quanto lo
     * schermo, e smassimizzandole le rimpicciolisce. L'app lo applica dopo: fino ad
     * allora si legge la misura vecchia, e se coincide con `rect` va imposta lo stesso.
     */
    _place(win, rect, force = false) {
        if (!rect)
            return;
        if (win.get_maximize_flags()) { // es. mezza finestra affiancata da GNOME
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

    // --- evidenziazione ---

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
     * Lampo rosso sulla finestra il cui comando è stato rifiutato. Non è un'animazione,
     * così si vede anche con le animazioni di GNOME disattivate.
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
        if (!entry?.leaf)
            return;
        this._releaseGrab();
        const moving = MOVE_OPS.includes(op);
        this._grab = {
            win, moving,
            rect: box(win.get_frame_rect()),
            undo: moving ? null : entry.screen.tree.snapshot(),
            sizeId: moving ? 0 : win.connect('size-changed', () => this._queueLiveResize()),
            liveId: 0,
        };
    }

    _releaseGrab() {
        const grab = this._grab;
        this._grab = null;
        if (grab?.sizeId)
            grab.win.disconnect(grab.sizeId);
        if (grab?.liveId)
            GLib.source_remove(grab.liveId);
    }

    _grabEnd() {
        const grab = this._grab;
        const entry = this._entries.get(grab?.win);
        if (entry?.leaf) {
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

    /** Adatta le vicine mentre si trascina un bordo, una volta per ciclo. */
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

    /** Ricalcola le misure partendo sempre da quelle di inizio trascinamento. */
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

    /** Finestra affiancata sotto il puntatore e lato su cui rilasciare. */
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
        const target = this._dropTarget(this._entries.get(this._grab.win));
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
            undo.forEach(fn => fn()); // non ci starebbero: torna al suo posto
            this._refuse(entry.leaf.win);
            return;
        }
        if (!side)
            target.entry.screen = entry.screen;
        if (moved) {
            const from = entry.screen;
            entry.screen = screen;
            entry.leaf.win.move_to_monitor(screen.monitor);
            if (!side)
                leaf.win.move_to_monitor(from.monitor);
        }
    }
}
