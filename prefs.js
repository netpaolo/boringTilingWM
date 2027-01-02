// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {AUTHOR, LICENSE, MOTTO} from './about.js';

// marks the text for translation, which happens when it is shown
const N_ = text => text;

const SHORTCUTS = {
    'focus-left': N_('Focus left'),
    'focus-right': N_('Focus right'),
    'focus-up': N_('Focus up'),
    'focus-down': N_('Focus down'),
    'move-left': N_('Move left'),
    'move-right': N_('Move right'),
    'move-up': N_('Move up'),
    'move-down': N_('Move down'),
    'stack': N_('Stack with neighbor, or unstack'),
    'rotate': N_('Toggle rows and columns'),
    'wider': N_('Wider'),
    'narrower': N_('Narrower'),
    'taller': N_('Taller'),
    'shorter': N_('Shorter'),
    'toggle-float': N_('Float or tile app'),
    'toggle-tiling': N_('Turn tiling on or off'),
};

export default class BoringTilingPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const about = new Gtk.Button({
            icon_name: 'help-about-symbolic',
            tooltip_text: _('About'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        about.connect('clicked', () => this._showAbout(window));
        const general = new Adw.PreferencesGroup({title: _('General'), header_suffix: about});
        page.add(general);
        const enabled = new Adw.SwitchRow({title: _('Tiling')});
        settings.bind('enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(enabled);
        const gap = Adw.SpinRow.new_with_range(0, 64, 1);
        gap.title = _('Gap between windows');
        settings.bind('gap', gap, 'value', Gio.SettingsBindFlags.DEFAULT);
        general.add(gap);
        const single = new Adw.SwitchRow({
            title: _('Center a single window'),
            subtitle: _('A lone window stays centered and is not resized'),
        });
        settings.bind('center-single', single, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(single);
        const border = new Adw.SwitchRow({
            title: _('Highlight the focused window'),
            subtitle: _('Border in the GNOME accent color'),
        });
        settings.bind('border', border, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(border);
        const floating = new Adw.SwitchRow({title: _('Border on floating windows')});
        settings.bind('floating-border', floating, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('border', floating, 'sensitive', Gio.SettingsBindFlags.GET);
        general.add(floating);
        general.add(this._detachedColorRow(settings));
        const width = Adw.SpinRow.new_with_range(0, 16, 1);
        width.title = _('Border width');
        width.subtitle = _('0 hides it');
        settings.bind('border-width', width, 'value', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('border', width, 'sensitive', Gio.SettingsBindFlags.GET);
        general.add(width);

        page.add(this._floatingApps(settings));

        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: _('Restore default shortcuts'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => this._confirmReset(window, settings));
        const keys = new Adw.PreferencesGroup({
            header_suffix: reset,
            title: _('Shortcuts'),
            description: _('Click to change them. If one does not respond, GNOME is already using it.'),
        });
        page.add(keys);
        for (const [key, title] of Object.entries(SHORTCUTS))
            keys.add(this._shortcutRow(window, settings, key, _(title)));
    }

    _detachedColorRow(settings) {
        const button = new Gtk.ColorDialogButton({
            dialog: new Gtk.ColorDialog({with_alpha: false}),
            valign: Gtk.Align.CENTER,
        });
        const row = new Adw.ActionRow({
            title: _('Border color of detached windows'),
            subtitle: _('Those of the apps taken out of the grid'),
            activatable_widget: button,
        });
        row.add_suffix(button);
        const update = () => {
            const rgba = new Gdk.RGBA();
            if (rgba.parse(settings.get_string('detached-border-color')) && !rgba.equal(button.rgba))
                button.rgba = rgba;
        };
        update();
        settings.connect('changed::detached-border-color', update);
        button.connect('notify::rgba',
            () => settings.set_string('detached-border-color', button.rgba.to_string()));
        const sensitive = () => {
            row.sensitive = settings.get_boolean('border') && settings.get_boolean('floating-border');
        };
        sensitive();
        settings.connect('changed::border', sensitive);
        settings.connect('changed::floating-border', sensitive);
        return row;
    }

    /** Apps kept out of the grid, with a button to put them back. */
    _floatingApps(settings) {
        const group = new Adw.PreferencesGroup({
            title: _('Floating apps'),
            description: _('They stay out of the grid. Remove one to tile it again.'),
        });
        let rows = [];
        const update = () => {
            rows.forEach(row => group.remove(row));
            const ids = settings.get_strv('floating-apps');
            const installed = ids.length ? Gio.AppInfo.get_all() : [];
            group.visible = ids.length > 0;
            rows = ids.map(id => {
                // may be the app id or the window class; if uninstalled, the id is shown
                const app = installed.find(a => a.get_id() === `${id}.desktop`) ??
                    installed.find(a => a.get_startup_wm_class() === id) ??
                    installed.find(a => a.get_id()?.toLowerCase() === `${id}.desktop`.toLowerCase());
                const row = new Adw.ActionRow({use_markup: false, title: app?.get_display_name() ?? id});
                const icon = app?.get_icon();
                row.add_prefix(new Gtk.Image({
                    ...icon ? {gicon: icon} : {icon_name: 'application-x-executable-symbolic'},
                    pixel_size: 32,
                }));
                const remove = new Gtk.Button({
                    icon_name: 'window-close-symbolic',
                    tooltip_text: _('Tile again'),
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                remove.connect('clicked', () => settings.set_strv('floating-apps',
                    settings.get_strv('floating-apps').filter(other => other !== id)));
                row.add_suffix(remove);
                group.add(row);
                return row;
            });
        };
        settings.connect('changed::floating-apps', update);
        update();
        return group;
    }

    _showAbout(window) {
        const view = new Adw.ToolbarView({
            content: new Adw.StatusPage({
                paintable: Gdk.Texture.new_from_filename(`${this.path}/icon.png`),
                title: this.metadata.name,
                description: `${_('Version %s').replace('%s', this.metadata['version-name'])}\n\n<i>${MOTTO}</i>\n\n${AUTHOR}\n<small>${LICENSE}</small>`,
            }),
        });
        view.add_top_bar(new Adw.HeaderBar({show_title: false}));
        new Adw.Dialog({
            title: _('About'),
            content_width: 380,
            child: view,
        }).present(window);
    }

    _confirmReset(window, settings) {
        const dialog = new Adw.AlertDialog({
            heading: _('Restore default shortcuts?'),
            body: _('All the shortcuts you changed will be lost.'),
        });
        dialog.add_response('cancel', _('Cancel'));
        dialog.add_response('reset', _('Restore'));
        dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response::reset',
            () => Object.keys(SHORTCUTS).forEach(key => settings.reset(key)));
        dialog.present(window);
    }

    /** The other action already using this combination, if any. */
    _usedBy(settings, key, value, mods) {
        return Object.keys(SHORTCUTS).find(other => other !== key &&
            settings.get_strv(other).some(accel => {
                const [ok, otherValue, otherMods] = Gtk.accelerator_parse(accel);
                return ok && otherValue === value && otherMods === mods;
            }));
    }

    _shortcutRow(window, settings, key, title) {
        const row = new Adw.ActionRow({title, activatable: true});
        const label = new Gtk.Label({css_classes: ['dim-label']});
        row.add_suffix(label);
        const update = () => {
            const [ok, value, mods] = Gtk.accelerator_parse(settings.get_strv(key)[0] ?? '');
            label.label = ok && value ? Gtk.accelerator_get_label(value, mods) : _('None');
        };
        settings.connect(`changed::${key}`, update);
        update();
        row.connect('activated', () => this._capture(window, settings, key, title));
        return row;
    }

    _capture(window, settings, key, title) {
        const dialog = new Adw.AlertDialog({
            heading: title,
            body: _('Press the new shortcut.\nBackspace removes it, Esc cancels.'),
        });
        dialog.add_response('cancel', _('Cancel'));

        const controller = new Gtk.EventControllerKey({
            propagation_phase: Gtk.PropagationPhase.CAPTURE,
        });
        controller.connect('key-pressed', (_c, keyval, keycode, state) => {
            const mods = state & Gtk.accelerator_get_default_mod_mask();
            if (!mods && keyval === Gdk.KEY_Escape) {
                dialog.close();
            } else if (!mods && keyval === Gdk.KEY_BackSpace) {
                settings.set_strv(key, []);
                dialog.close();
            } else {
                // the key without modifiers: Shift+1 stays "1", not "!"
                const [ok, plain] = Gdk.Display.get_default().translate_key(keycode, 0, 0);
                const value = Gdk.keyval_to_lower(ok ? plain : keyval);
                if (mods & ~Gdk.ModifierType.SHIFT_MASK && Gtk.accelerator_valid(value, mods)) {
                    const other = this._usedBy(settings, key, value, mods);
                    if (other) {
                        // stay open: another combination can be pressed right away
                        dialog.body = _('%s is already used by “%s”.\nPress another one, or Esc to cancel.')
                            .replace('%s', () => Gtk.accelerator_get_label(value, mods))
                            .replace('%s', () => _(SHORTCUTS[other]));
                    } else {
                        settings.set_strv(key, [Gtk.accelerator_name(value, mods)]);
                        dialog.close();
                    }
                }
            }
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);

        // let combinations already taken by the shell get here too
        const surface = window.get_surface();
        surface.inhibit_system_shortcuts(null);
        dialog.connect('closed', () => surface.restore_system_shortcuts());
        dialog.present(window);
    }
}
