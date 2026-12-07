import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {_, initTranslator} from './lib/i18n.js';
import {formatShortcut, hasPrimaryShortcutModifier, migrateLegacyShortcut} from './lib/searchUtils.js';

const SHORTCUT_KEY = 'quickspot-toggle-shortcut';

const MODIFIER_KEYVALS = new Set([
    Gdk.KEY_Control_L, Gdk.KEY_Control_R,
    Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
    Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
    Gdk.KEY_Super_L, Gdk.KEY_Super_R,
    Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Caps_Lock,
]);

function addComboSetting(group, settings, key, title, subtitle, options) {
    const model = new Gtk.StringList();
    for (const [, label] of options)
        model.append(label);

    const row = new Adw.ComboRow({
        title,
        subtitle,
        model,
    });

    const current = settings.get_string(key);
    row.selected = Math.max(0, options.findIndex(([val]) => val === current));

    row.connect('notify::selected', () => {
        const chosen = options[row.selected]?.[0];
        if (chosen && chosen !== settings.get_string(key))
            settings.set_string(key, chosen);
    });
    group.add(row);
}

function addSwitchSetting(group, settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({
        title,
        subtitle,
    });
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    group.add(row);
}

export default class QuickSpotPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        initTranslator(str => this.gettext(str));
        const settings = this.getSettings();
        migrateLegacyShortcut(settings);
        window._quickspotSettings = settings;

        // --- Page 1: Shortcuts ---
        const keyPage = new Adw.PreferencesPage({
            title: _('Shortcuts'),
            icon_name: 'input-keyboard-symbolic',
        });

        const keyGroup = new Adw.PreferencesGroup({
            title: _('Toggle Shortcut'),
            description: _('If using Alt+Space, first unbind "Activate the window menu" in Settings → Keyboard → Shortcuts → Windows.'),
        });

        const row = new Adw.ActionRow({
            title: _('Custom Shortcut'),
            subtitle: _('Click this row then press a key combination · Esc to cancel · Backspace to clear'),
            activatable: true,
            focusable: true,
        });

        const label = new Gtk.Label({
            label: formatShortcut(settings.get_strv(SHORTCUT_KEY)),
            valign: Gtk.Align.CENTER,
        });
        row.add_suffix(label);

        let capturing = false;
        const refreshLabel = () => {
            label.label = formatShortcut(settings.get_strv(SHORTCUT_KEY));
        };
        const stopCapture = () => {
            if (!capturing)
                return;
            capturing = false;
            refreshLabel();
        };

        row.connect('activated', () => {
            capturing = true;
            label.label = _('Press a key combination…');
            row.grab_focus();
        });

        const keyController = new Gtk.EventControllerKey();
        keyController.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
        keyController.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            if (!capturing)
                return Gdk.EVENT_PROPAGATE;

            if (MODIFIER_KEYVALS.has(keyval))
                return Gdk.EVENT_STOP;

            const mask = state & Gtk.accelerator_get_default_mod_mask();

            if (mask === 0 && keyval === Gdk.KEY_Escape) {
                stopCapture();
                return Gdk.EVENT_STOP;
            }

            if (mask === 0 && keyval === Gdk.KEY_BackSpace) {
                capturing = false;
                settings.set_strv(SHORTCUT_KEY, []);
                refreshLabel();
                return Gdk.EVENT_STOP;
            }

            const lowerKeyval = Gdk.keyval_to_lower(keyval);
            if (!hasPrimaryShortcutModifier(mask, Gdk.ModifierType.SHIFT_MASK) ||
                !Gtk.accelerator_valid(lowerKeyval, mask)) {
                label.label = _('Invalid shortcut (must include Ctrl / Alt / Super)');
                return Gdk.EVENT_STOP;
            }

            const binding = Gtk.accelerator_name(lowerKeyval, mask);
            capturing = false;
            if (binding)
                settings.set_strv(SHORTCUT_KEY, [binding]);
            refreshLabel();
            return Gdk.EVENT_STOP;
        });
        row.add_controller(keyController);

        const focusController = new Gtk.EventControllerFocus();
        focusController.connect('leave', () => stopCapture());
        row.add_controller(focusController);

        keyGroup.add(row);

        const presetRow = new Adw.ActionRow({
            title: _('Common Presets'),
            subtitle: _('Quickly switch to a common launcher shortcut'),
        });
        const btnBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });
        for (const [title, accel] of [
            ['Ctrl+Space', '<Control>space'],
            ['Alt+Space', '<Alt>space'],
            ['Super+Space', '<Super>space'],
        ]) {
            const btn = new Gtk.Button({label: title});
            btn.connect('clicked', () => {
                capturing = false;
                settings.set_strv(SHORTCUT_KEY, [accel]);
            });
            btnBox.append(btn);
        }
        presetRow.add_suffix(btnBox);
        keyGroup.add(presetRow);
        keyPage.add(keyGroup);
        window.add(keyPage);

        const shortcutChangedId = settings.connect('changed::quickspot-toggle-shortcut', () => {
            if (!capturing)
                refreshLabel();
        });

        // --- Page 2: Appearance ---
        const appearPage = new Adw.PreferencesPage({
            title: _('Appearance'),
            icon_name: 'preferences-desktop-appearance-symbolic',
        });

        const appearGroup = new Adw.PreferencesGroup({
            title: _('Interface & Theme'),
        });

        addComboSetting(appearGroup, settings, 'theme', _('Color Theme'), _('Follows GNOME light/dark style by default'), [
            ['auto', _('Follow System')],
            ['dark', _('Dark')],
            ['light', _('Light')],
        ]);

        addComboSetting(appearGroup, settings, 'font-size', _('Font Size'), _('Scale search input and list typography'), [
            ['small', _('Small')],
            ['medium', _('Medium')],
            ['large', _('Large')],
        ]);

        const widthRow = new Adw.SpinRow({
            title: _('Panel Width (px)'),
            subtitle: _('Full 560–1100 px range (automatically clamped to screen width)'),
            adjustment: new Gtk.Adjustment({
                lower: 560,
                upper: 1100,
                step_increment: 20,
                page_increment: 60,
                value: settings.get_int('panel-width'),
            }),
        });
        settings.bind('panel-width', widthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        appearGroup.add(widthRow);

        addSwitchSetting(appearGroup, settings, 'show-preview', _('Right Preview Pane'), _('Show large icons, file metadata, text snippets, math cards, and definitions'));

        appearPage.add(appearGroup);
        window.add(appearPage);

        // --- Page 3: Search & Providers ---
        const searchPage = new Adw.PreferencesPage({
            title: _('Search & Features'),
            icon_name: 'system-search-symbolic',
        });

        const searchGroup = new Adw.PreferencesGroup({
            title: _('Search Engine & Modules'),
        });

        addComboSetting(searchGroup, settings, 'search-engine', _('Default Web Search Engine'), _('Used for "? query" or when no local results match'), [
            ['google', 'Google'],
            ['bing', 'Bing'],
            ['duckduckgo', 'DuckDuckGo'],
            ['baidu', _('Baidu')],
        ]);

        addSwitchSetting(searchGroup, settings, 'enable-global-files', _('Global File Search'), _('Async search under $HOME via fd / localsearch (Ctrl+Enter reveals folder)'));
        addSwitchSetting(searchGroup, settings, 'enable-dbus-providers', _('GNOME Search Providers'), _('Integrate Calendar, Clocks, Characters, Firefox via D-Bus SearchProvider2'));
        addSwitchSetting(searchGroup, settings, 'enable-bookmarks', _('Browser Bookmarks'), _('Read bookmarks from Chrome, Chromium, Brave, Edge, and Vivaldi profiles'));
        addSwitchSetting(searchGroup, settings, 'enable-clipboard', _('Clipboard History'), _('Type "cb" to browse recent copies; disabling stops monitoring and clears memory'));
        addSwitchSetting(searchGroup, settings, 'enable-dictionary', _('Online Dictionary & Translation'), _('Type "dict <word>" for definitions or "tr / fy <text>" for live translation'));

        const proxyRow = new Adw.EntryRow({
            title: _('HTTP/SOCKS Proxy (optional, e.g. http://127.0.0.1:7897)'),
            text: settings.get_string('proxy-url'),
            show_apply_button: true,
        });
        proxyRow.connect('apply', () => {
            settings.set_string('proxy-url', proxyRow.text.trim());
        });
        searchGroup.add(proxyRow);

        searchPage.add(searchGroup);
        window.add(searchPage);

        window.connect('close-request', () => {
            if (shortcutChangedId)
                settings.disconnect(shortcutChangedId);
            window._quickspotSettings = null;
            initTranslator(null);
            return false;
        });
    }
}
