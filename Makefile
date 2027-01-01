UUID = boringTilingWM@netpaolo.github.io
DEST = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
SCHEMA = schemas/org.gnome.shell.extensions.boring-tiling-wm.gschema.xml
# files that `gnome-extensions pack` does not pick up on its own
EXTRA = about.js wm.js highlight.js tree.js snap.js icon.png LICENSE
FILES = metadata.json extension.js prefs.js stylesheet.css $(EXTRA) schemas locale

.PHONY: install uninstall pack test test-shell locale po

install: locale
	glib-compile-schemas --strict schemas
	mkdir -p $(DEST)
	# --remove-destination: the shell keeps gschemas.compiled and the translations mapped,
	# rewriting them in place crashes it. This way the old files stay valid until logout.
	cp -r --remove-destination $(FILES) $(DEST)

uninstall:
	rm -rf $(DEST)

# build the zip to upload to extensions.gnome.org or attach to a release
pack:
	gnome-extensions pack --force --podir=po --schema=$(SCHEMA) \
		$(addprefix --extra-source=,$(EXTRA)) .

test:
	gjs -m test/tree.js

# try the extension in separate GNOME Shells, without a screen
test-shell:
	test/shell/run.sh

# compile the translations
locale:
	for po in po/*.po; do \
		dir=locale/$$(basename $$po .po)/LC_MESSAGES; \
		mkdir -p $$dir && msgfmt --check -o $$dir/$(UUID).mo $$po || exit 1; \
	done

# update the .po files after changing the text in the code
po:
	xgettext --from-code=UTF-8 --language=JavaScript --keyword=_ --keyword=N_ \
		--package-name=boringTilingWM --no-location -o po/messages.pot extension.js prefs.js
	for po in po/*.po; do msgmerge --quiet --update --backup=none $$po po/messages.pot || exit 1; done
