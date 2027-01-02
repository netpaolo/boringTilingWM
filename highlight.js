// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

const FLASH_MS = 300; // how long the flash lasts when a command is refused
const WINDOW_RADIUS = 12; // corner radius of GNOME windows

/** Border around the focused window, and red flash on a window whose command was refused. */
export class Highlight {
    /** `isTiled(win)`: is it in the grid? `isDetached(win)`: did the user take it out? */
    constructor(settings, isTiled, isDetached) {
        this._settings = settings;
        this._isTiled = isTiled;
        this._isDetached = isDetached;
        this._win = null;
        this._winIds = [];
        this._flashId = 0;

        this._border = new St.Widget({style_class: 'boring-tiling-focus', visible: false});
        global.window_group.add_child(this._border);
        this._flash = new St.Widget({style_class: 'boring-tiling-refused', visible: false});
        global.window_group.add_child(this._flash);

        this._settingIds = ['border', 'floating-border', 'detached-border-color', 'border-width'].map(
            key => settings.connect(`changed::${key}`, () => this.update()));
        this._restackedId = global.display.connect('restacked', () => this.update());
    }

    destroy() {
        this.watch(null);
        this._settingIds.forEach(id => this._settings.disconnect(id));
        global.display.disconnect(this._restackedId);
        this._hideFlash();
        this._border.destroy();
        this._flash.destroy();
    }

    /** Puts the border around `win`, or removes it if null. */
    watch(win) {
        this._winIds.forEach(id => this._win.disconnect(id));
        this._win = win;
        this._winIds = win ? ['size-changed', 'position-changed'].map(
            name => win.connect(name, () => this.update())) : [];
        this.update();
    }

    /** The window is going away. */
    forget(win) {
        if (this._win === win)
            this.watch(null);
    }

    update() {
        const win = this._win;
        const actor = win?.get_compositor_private();
        const width = this._settings.get_int('border-width');
        this._border.visible = !!actor && width > 0 && this._isWanted(win);
        if (!this._border.visible)
            return;
        let style = `border-width: ${width}px; border-radius: ${WINDOW_RADIUS + width}px;`;
        if (this._isDetached(win))
            style += ` border-color: ${this._settings.get_string('detached-border-color')};`;
        if (this._border.style !== style)
            this._border.style = style;
        const r = win.get_frame_rect();
        this._border.set_position(r.x - width, r.y - width);
        this._border.set_size(r.width + 2 * width, r.height + 2 * width);
        if (actor.get_parent() === global.window_group)
            global.window_group.set_child_above_sibling(this._border, actor);
    }

    _isWanted(win) {
        return this._settings.get_boolean('enabled') && this._settings.get_boolean('border') &&
            !win.minimized && !win.fullscreen && !win.is_maximized() &&
            win.showing_on_its_workspace() && win.window_type !== Meta.WindowType.DESKTOP &&
            (this._settings.get_boolean('floating-border') || this._isTiled(win));
    }

    /** It is not an animation, so it is visible even with GNOME animations turned off. */
    flash(win) {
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
}
