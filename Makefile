UUID = boringTilingWM@netpaolo.github.io
DEST = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
FILES = metadata.json icon.png extension.js about.js wm.js tree.js snap.js prefs.js stylesheet.css LICENSE schemas locale

.PHONY: install uninstall test locale po

install: locale
	glib-compile-schemas --strict schemas
	mkdir -p $(DEST)
	# --remove-destination: la shell tiene mappati gschemas.compiled e le traduzioni,
	# riscriverli sul posto la fa crashare. Così i vecchi file restano validi fino al logout.
	cp -r --remove-destination $(FILES) $(DEST)

uninstall:
	rm -rf $(DEST)

test:
	gjs -m test/tree.js

# compila le traduzioni
locale:
	for po in po/*.po; do \
		dir=locale/$$(basename $$po .po)/LC_MESSAGES; \
		mkdir -p $$dir && msgfmt --check -o $$dir/$(UUID).mo $$po || exit 1; \
	done

# aggiorna i file .po dopo aver cambiato i testi nel codice
po:
	xgettext --from-code=UTF-8 --language=JavaScript --keyword=_ --keyword=N_ \
		--package-name=boringTilingWM --no-location -o po/messages.pot extension.js prefs.js
	for po in po/*.po; do msgmerge --quiet --update --backup=none $$po po/messages.pot || exit 1; done
