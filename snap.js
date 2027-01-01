// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

const KEYS = ['toggle-tiled-left', 'toggle-tiled-right'];
// Mutter setting -> our key recording that we turned it off
const OVERRIDES = {
    'edge-tiling': 'snap-disabled',
    // a lone tile covers over 80% of the screen: an app reopening at that size would
    // be maximized by Mutter, and visibly shrink when we tile it
    'auto-maximize': 'auto-maximize-disabled',
};

/**
 * Turns GNOME's snapping and automatic maximization off while tiling is on, then
 * restores them. The `*-disabled` keys record what we turned off: disable() may not be
 * called at the end of the session, and without them the user's choice would be lost.
 */
export class SnapBlocker {
    constructor(settings) {
        this._settings = settings;
        this._mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._id = settings.connect('changed::enabled', () => this._update());
        this._update();
    }

    destroy() {
        this._settings.disconnect(this._id);
        this._restore();
    }

    _update() {
        if (this._settings.get_boolean('enabled'))
            this._block();
        else
            this._restore();
    }

    _block() {
        for (const [key, note] of Object.entries(OVERRIDES)) {
            if (this._mutter.get_boolean(key)) {
                this._settings.set_boolean(note, true);
                this._mutter.set_boolean(key, false);
            }
        }
        KEYS.forEach(key => Meta.keybindings_set_custom_handler(key, () => {}));
    }

    _restore() {
        KEYS.forEach(key => Meta.keybindings_set_custom_handler(key, null));
        for (const [key, note] of Object.entries(OVERRIDES)) {
            if (!this._settings.get_boolean(note))
                continue;
            this._mutter.reset(key);
            if (!this._mutter.get_boolean(key))
                this._mutter.set_boolean(key, true);
            this._settings.set_boolean(note, false);
        }
    }
}
