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
- [Maximized and fullscreen windows](#maximized-and-fullscreen-windows)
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

To remove it, disable it first, so that GNOME's own window settings are restored:

    gnome-extensions disable boringTilingWM@netpaolo.github.io
    gnome-extensions uninstall boringTilingWM@netpaolo.github.io

## How it works

Each new window goes where there is most room: it splits the largest window along its
longer side, or the focused one if they are the same size.

No window shrinks below its app's minimum size. If the largest window cannot be split,
the new one goes wherever else it fits. If the screen is full it stays free, above the
grid, and tiles itself as soon as space opens up.

While tiling is on, GNOME's snapping (dragging to the side edges and
`Super+Left/Right`) is off; dragging to the top edge still maximizes.
GNOME's automatic maximization of large new windows is off too. Turning off tiling or the
extension restores both.

The extension does not remember window sizes: a window that leaves the grid, or that is there
when tiling is turned off, stays as it is, and from then on GNOME handles it.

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

Detached windows have a [border](#border) of a different color. If the window was the only one
tiled on its screen, it shrinks and moves to the center.

Dialogs, fixed-size windows and "always on top" windows stay free on their own.

## Maximized and fullscreen windows

They stay in their workspace and cover the others, keeping their place in the grid: when you
restore them they are back where they were. Floating windows stay above a maximized window,
but not above a fullscreen one.

- If you open, move or restore from minimized a window next to a maximized one, the latter is
  no longer maximized and the two are tiled. Not if the window that arrives floats. A
  fullscreen window is tiled only when it leaves fullscreen.
- If you move a maximized window, or restore it from minimized, where there are other tiled
  ones, it is tiled with them.

## Preferences

The "Tiling" button in the quick settings turns tiling on and off; the arrow next to it
opens the menu with the preferences.

<img src="screenshots/en/menu.png" width="400" alt="Tiling menu in the quick settings: Tiling enabled, Preferences, About">

<img src="screenshots/en/preferenze.png" width="560" alt="Preferences window, General section">

The shortcuts are further down in the same window.

### Border

The focused window is highlighted with a border in GNOME's accent color, which you can
turn off. Windows detached with `Super+T` have a color of their own, orange unless you change
it. Floating windows can go without the border. The width is adjustable: 0 hides it.

### Center a single window

A window alone in its workspace stays centered without being resized, and can be moved and
resized freely. If it was tiled, it keeps the size it had in the grid.

![A single window in the center of the screen](screenshots/en/singola.png)

## Development

To install from source you also need gettext (for `msgfmt`): run `make install` in the
project folder, then log out and back in. `make uninstall` removes the extension.

`make pack` builds the `.zip` file to publish.

`make test` runs the tree tests with `gjs`, without starting GNOME Shell.

`make test-shell` tries the extension in separate GNOME Shells without a screen, with one and
two monitors: it opens windows, maximizes them, drags them and checks where they end up. It
does not touch your session.

| File | Contents |
|---|---|
| `tree.js` | tree and geometry, with no GNOME dependencies |
| `wm.js` | connects the tree to the windows |
| `highlight.js` | border around the focused window and refusal flash |
| `snap.js` | turns GNOME's snapping and automatic maximization off and restores them |
| `extension.js` | shortcuts and quick settings button |
| `prefs.js` | preferences |
| `about.js` | text of the About window |
| `stylesheet.css` | style of the border, the drag preview and the red flash |
| `test/` | tests of the tree and, in `test/shell/`, in GNOME Shell |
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
