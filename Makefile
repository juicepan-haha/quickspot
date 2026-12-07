UUID = quickspot@wentworth
DOMAIN = $(UUID)
SCHEMA = schemas/org.gnome.shell.extensions.quickspot.gschema.xml
DIST_DIR = dist
ZIP_FILE = $(DIST_DIR)/$(UUID).shell-extension.zip
INSTALL_DIR = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: all pot pack install test clean

all: pack

pot:
	xgettext --from-code=UTF-8 --language=JavaScript --keyword=_ \
		--package-name="QuickSpot" \
		--msgid-bugs-address="https://github.com/juicepan-haha/quickspot/issues" \
		--output=po/$(DOMAIN).pot \
		extension.js prefs.js lib/*.js

pack:
	mkdir -p $(DIST_DIR)
	msgfmt --check --statistics -o /dev/null po/zh_CN.po
	glib-compile-schemas --strict schemas
	chmod 0644 schemas/gschemas.compiled
	gnome-extensions pack . \
		--extra-source=lib \
		--extra-source=LICENSE \
		--podir=po \
		--gettext-domain=$(DOMAIN) \
		--schema=$(SCHEMA) \
		--force \
		-o $(DIST_DIR)
	@echo "Packed: $(ZIP_FILE)"

install: pack
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	python3 -m zipfile -e $(ZIP_FILE) "$(INSTALL_DIR)"
	glib-compile-schemas --strict "$(INSTALL_DIR)/schemas"
	chmod 0644 "$(INSTALL_DIR)/schemas/gschemas.compiled"
	@echo "Installed to $(INSTALL_DIR). Log out and back in on Wayland to load new JS modules."

test:
	glib-compile-schemas --strict schemas
	@for f in tests/test_*.js; do gjs -m "$$f" || exit 1; done
	@for f in extension.js prefs.js lib/*.js; do \
		out=$$(gjs -m "$$f" 2>&1); \
		if echo "$$out" | grep -q "SyntaxError"; then \
			echo "SYNTAX FAIL $$f"; echo "$$out"; exit 1; \
		fi; \
	done
	@echo "All tests and parse checks passed."

clean:
	rm -rf $(DIST_DIR) locale schemas/gschemas.compiled
