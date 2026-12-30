// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

const KEYS = ['toggle-tiled-left', 'toggle-tiled-right'];

/**
 * Spegne lo snap di GNOME finché il tiling è attivo e poi lo ripristina.
 * `snap-disabled` ricorda che l'abbiamo spento noi: a fine sessione disable()
 * può non essere chiamata, e senza questa nota si perderebbe la scelta dell'utente.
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
        if (this._mutter.get_boolean('edge-tiling')) {
            this._settings.set_boolean('snap-disabled', true);
            this._mutter.set_boolean('edge-tiling', false);
        }
        KEYS.forEach(key => Meta.keybindings_set_custom_handler(key, () => {}));
    }

    _restore() {
        KEYS.forEach(key => Meta.keybindings_set_custom_handler(key, null));
        if (!this._settings.get_boolean('snap-disabled'))
            return;
        this._mutter.reset('edge-tiling');
        if (!this._mutter.get_boolean('edge-tiling'))
            this._mutter.set_boolean('edge-tiling', true);
        this._settings.set_boolean('snap-disabled', false);
    }
}
