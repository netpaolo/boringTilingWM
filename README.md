<p align="center">
  <img src="icon.png" width="128" alt="">
</p>

<h1 align="center">Boring Tiling WM</h1>

English | [Italiano](README.it.md)

*An essential Vibe Cooked Tiling WM for GNOME*, by Paolo Raccuglia.

Essential i3-style tiling for GNOME Shell 51: open your windows and they arrange
themselves, without overlapping.

![Four tiled windows; the focused one has a blue border](screenshots/en/griglia.png)

- [Installation](#installation)
- [How it works](#how-it-works)
- [Shortcuts](#shortcuts)
- [Mouse](#mouse)
- [Floating windows](#floating-windows)
- [Preferences](#preferences)
- [Development](#development)

## Installation

You need GNOME Shell 51. Download the `.zip` file from the
[latest release](https://github.com/netpaolo/boringTilingWM/releases/latest) and, from the
folder where you saved it, run:

    gnome-extensions install --force boringTilingWM@netpaolo.github.io.shell-extension.zip

Then log out, log back in and run:

    gnome-extensions enable boringTilingWM@netpaolo.github.io

The interface follows your system language: Italian, or English for all others.

Do not run it alongside Forge or other tiling extensions.

To remove it, disable it first, so that GNOME's window snapping is restored:

    gnome-extensions disable boringTilingWM@netpaolo.github.io
    gnome-extensions uninstall boringTilingWM@netpaolo.github.io

## How it works

Each new window goes where there is most room: it splits the largest window along its
longer side, or the focused one if they are the same size.

No window shrinks below its app's minimum size. If the largest window cannot be split,
the new one goes wherever else it fits. If the screen is full it stays free, above the
grid, and tiles itself as soon as space opens up.

While tiling is on, GNOME's snapping (dragging to the side edges and
`Super+Left/Right`) is off; dragging to the top edge still maximizes. Turning off tiling or the extension restores it, and windows
also return to the position they had before being tiled.

## Shortcuts

| Keys | Action |
|---|---|
| `Ctrl+Super+Arrows` | move focus, also across monitors and to floating windows |
| `Ctrl+Shift+Super+Arrows` | move the window, also across monitors |
| `Super+B` | stack the window with its neighbor; press again to unstack |
| `Super+E` | toggle rows and columns |
| `Super+=` / `Super+-` | wider / narrower |
| `Shift+Super+=` / `Shift+Super+-` | taller / shorter |
| `Super+T` | float or tile the app |
| `Super+Y` | turn tiling on or off |

You can change them all in the [preferences](#preferences), which reject a combination
already used by another action and can restore the defaults.

If a command is not possible, for example because the windows would not fit, the window
flashes red.

For example, `Super+B` on Clocks, the third of three columns, stacks it below Files:

| Before | After `Super+B` |
|---|---|
| ![Three windows in three columns](screenshots/en/impila-prima.png) | ![Clocks below Files, in the same column](screenshots/en/impila-dopo.png) |

## Mouse

Drag a window onto another: the highlighted area shows where it will land.
Drag an edge to resize: the neighbors adapt.
Drag a window to the top edge of the screen to maximize it, as usual in GNOME.

| Near a side: it tiles there | In the center: the two swap |
|---|---|
| ![The left half of the target window is highlighted](screenshots/en/trascina-lato.png) | ![The whole target window is highlighted](screenshots/en/trascina-centro.png) |

## Floating windows

`Super+T` takes the app out of the grid and keeps it always above.

![Clocks floating above two tiled windows](screenshots/en/flottante.png)

It applies to the whole app: all its windows, including those opened later or after a
restart, stay out of the grid until you press `Super+T` again on one of them, or remove
the app from the list in the [preferences](#preferences).
On dialogs and fixed-size windows it only applies to that window.

Dialogs, fixed-size windows and "always on top" windows stay free on their own.

## Preferences

The "Tiling" button in the quick settings turns tiling on and off; the arrow next to it
opens the menu with the preferences.

<img src="screenshots/en/menu.png" width="400" alt="Tiling menu in the quick settings: Tiling enabled, Preferences, About">

<img src="screenshots/en/preferenze.png" width="560" alt="Preferences window, General section">

The shortcuts are further down in the same window.

### Border

The focused window is highlighted with a border in GNOME's accent color, which you can
turn off. Floating windows can go without it. The width is adjustable: 0 hides it.

### Center a single window

A window alone in its workspace stays centered at its own size, and can be moved and
resized freely.

![A single window in the center of the screen](screenshots/en/singola.png)

### Limit windows per workspace

You choose the maximum, 5 by default. Windows beyond it move to the first later workspace with room, creating one if
needed. If the moved window is the focused one, the view follows it.

- The count is separate for each monitor and excludes floating windows, dialogs and
  minimized windows.
- It does not apply to secondary monitors if GNOME uses workspaces on the primary only.
- With a fixed number of workspaces, if they are all full the window stays where it is.

### Maximized windows in their own workspace

On by default. When you maximize a window or make it fullscreen, it moves to a new
workspace right after the current one. When you restore it, it goes back to its place;
if you close it, the view goes back to the workspace it came from.

- If you open, move or restore from minimized a window next to a maximized one, the latter is no longer maximized:
  it stays in the same workspace and the two are tiled. This happens even with the option
  off, but not if the window that arrives floats. A fullscreen window is tiled only when
  it leaves fullscreen.
- If you move a maximized window, or restore it from minimized, where there are other tiled ones, it is tiled with them.
- If you move it to another workspace or monitor, it stays there when you restore it.
- It stays where it is if it is already alone on its monitor, or if it opens maximized
  or fullscreen.
- It does not apply to secondary monitors if GNOME uses workspaces on the primary only.
- With a fixed number of workspaces it uses an empty one; if there is none, it stays
  where it is.

## Development

To install from source you also need gettext (for `msgfmt`): run `make install` in the
project folder, then log out and back in. `make uninstall` removes the extension.

`make pack` builds the `.zip` file to publish.

`make test` runs the tree tests with `gjs`, without starting GNOME Shell.

| File | Contents |
|---|---|
| `tree.js` | tree and geometry, with no GNOME dependencies |
| `wm.js` | connects the tree to the windows |
| `snap.js` | turns GNOME's snapping off and restores it |
| `extension.js` | shortcuts and quick settings button |
| `prefs.js` | preferences |
| `about.js` | text of the About window |
| `stylesheet.css` | style of the border, the drag preview and the red flash |
| `po/` | translations |
| `schemas/` | settings and default values |
| `metadata.json` | extension data; the version number is in `version-name` |

### Translations

The text in the code is in English; translations live in `po/`. After changing a text,
`make po` updates the `.po` files for you to complete. For a new language, copy
`po/messages.pot` to `po/<language>.po`, set `Language` in the header and translate:
`make install` compiles and installs everything.

## License

Copyright (C) 2026 Paolo Raccuglia. Distributed under the GNU GPL 3.0 or later
(GPL-3.0-or-later): see [`LICENSE`](LICENSE).
