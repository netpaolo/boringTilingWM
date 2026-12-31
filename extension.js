// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {MessageDialogContent} from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ModalDialog} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {PopupSwitchMenuItem} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {AUTHOR, ICON, LICENSE, MOTTO} from './about.js';
import {SnapBlocker} from './snap.js';
import {WindowManager} from './wm.js';

const MENU_NAME = 'boringTilingWM';

/** Quick settings button: turns tiling on and off and opens the preferences. */
const TilingToggle = GObject.registerClass(
class TilingToggle extends QuickMenuToggle {
    _init(extension, settings) {
        super._init({title: _('Tiling'), iconName: ICON, toggleMode: true});
        settings.bind('enabled', this, 'checked', Gio.SettingsBindFlags.DEFAULT);
        this.menu.setHeader(ICON, MENU_NAME);
        this.menu.box.add_style_class_name('boring-tiling-menu');

        const item = new PopupSwitchMenuItem(_('Tiling enabled'), settings.get_boolean('enabled'));
        item.connect('toggled', (_item, on) => settings.set_boolean('enabled', on));
        settings.connectObject('changed::enabled',
            () => item.setToggleState(settings.get_boolean('enabled')), this);
        this.menu.addMenuItem(item);

        this.menu.addAction(_('Preferences'), () => {
            Main.panel.closeQuickSettings();
            extension.showPreferences();
        });
        this.menu.addAction(_('About…'), () => {
            Main.panel.closeQuickSettings();
            extension.showAbout();
        });
    }
});

export default class BoringTilingExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._wm = new WindowManager(this._settings);
        this._snap = new SnapBlocker(this._settings);
        this._addKeybindings();
        this._addIndicator();
        // on the lock screen only the controls are hidden: see disable()
        this._sessionId = Main.sessionMode.connect('updated', () => this._updateIndicator());
    }

    disable() {
        // The 'unlock-dialog' session mode is needed because the window layout only
        // lives in memory: without it, every screen lock would call disable() and lose
        // the arrangement of all open windows. While locked, the panel icon and the
        // quick settings button are hidden, and the shortcuts do not run because they
        // are registered for Shell.ActionMode.NORMAL only.
        Main.sessionMode.disconnect(this._sessionId);
        this._actions.forEach(name => Main.wm.removeKeybinding(name));
        this._settings.disconnect(this._enabledId);
        this._about?.destroy();
        this._toggleItem.destroy();
        this._indicator.destroy();
        this._snap.destroy();
        this._wm.destroy();
        this._toggleItem = this._icon = this._indicator = this._snap = this._wm = this._settings = this._actions = null;
    }

    /** GNOME refuses to open them twice: if already open, brings them to the front. */
    showPreferences() {
        const open = global.get_window_actors().map(a => a.meta_window).find(w =>
            w.title === this.metadata.name && w.get_wm_class() === 'org.gnome.Shell.Extensions');
        if (open)
            Main.activateWindow(open);
        else
            this.openPreferences();
    }

    showAbout() {
        if (this._about)
            return;
        this._about = new ModalDialog();
        this._about.connect('destroy', () => (this._about = null));
        this._about.contentLayout.add_child(new St.Icon({
            gicon: Gio.icon_new_for_string(`${this.path}/icon.png`),
            icon_size: 96,
            x_align: Clutter.ActorAlign.CENTER,
        }));
        this._about.contentLayout.add_child(new MessageDialogContent({
            title: this.metadata.name,
            description: `${_('Version %s').replace('%s', this.metadata['version-name'])}\n\n${MOTTO}\n\n${AUTHOR}\n${LICENSE}`,
        }));
        this._about.setButtons([{
            label: _('Close'),
            action: () => this._about.close(),
            default: true,
            key: Clutter.KEY_Escape,
        }]);
        this._about.open();
    }

    _toggle() {
        this._settings.set_boolean('enabled', !this._settings.get_boolean('enabled'));
    }

    _addKeybindings() {
        const wm = this._wm;
        const actions = {
            'stack': () => wm.stack(),
            'rotate': () => wm.rotate(),
            'wider': () => wm.resize(false, 1),
            'narrower': () => wm.resize(false, -1),
            'taller': () => wm.resize(true, 1),
            'shorter': () => wm.resize(true, -1),
            'toggle-float': () => wm.toggleFloat(),
            'toggle-tiling': () => this._toggle(),
        };
        for (const dir of ['left', 'right', 'up', 'down']) {
            actions[`focus-${dir}`] = () => wm.focus(dir);
            actions[`move-${dir}`] = () => wm.move(dir);
        }
        this._actions = Object.keys(actions);
        for (const name of this._actions) {
            Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL, actions[name]);
        }
    }

    _addIndicator() {
        this._indicator = new SystemIndicator();
        this._icon = this._indicator._addIndicator();
        this._icon.icon_name = ICON;
        this._toggleItem = new TilingToggle(this, this._settings);
        this._indicator.quickSettingsItems.push(this._toggleItem);
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        this._enabledId = this._settings.connect('changed::enabled', () => this._updateIndicator());
        this._updateIndicator();
    }

    /** The panel icon only shows while tiling is on, like Wi-Fi or Bluetooth. */
    _updateIndicator() {
        const locked = Main.sessionMode.isLocked;
        this._icon.visible = !locked && this._settings.get_boolean('enabled');
        this._toggleItem.visible = !locked;
    }
}
