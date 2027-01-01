// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

// An empty window for the tests: window.js TITLE APP_ID
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const [title, app] = ARGV;
GLib.set_prgname(app);
Gtk.init();
const loop = new GLib.MainLoop(null, false);
const win = new Gtk.Window({title, default_width: 400, default_height: 300});
win.connect('close-request', () => loop.quit());
win.present();
loop.run();
