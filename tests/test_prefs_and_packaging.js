import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function assert(cond, msg) {
    if (!cond)
        throw new Error(`ASSERTION FAILED: ${msg}`);
}

const repoDir = GLib.path_get_dirname(GLib.path_get_dirname(Gio.File.new_for_uri(import.meta.url).get_path()));

function readText(rel) {
    const [, b] = GLib.file_get_contents(GLib.build_filenamev([repoDir, rel]));
    return new TextDecoder('utf-8').decode(b);
}

// 1. Metadata EGO compliance
const meta = JSON.parse(readText('metadata.json'));
assert(meta.uuid === 'quickspot@wentworth', 'uuid matches');
assert(meta['gettext-domain'] === 'quickspot@wentworth', 'gettext-domain set');
assert(typeof meta.url === 'string' && meta.url.startsWith('https://github.com/'), 'GitHub url set');
assert(!('version' in meta), 'version omitted in source metadata.json for EGO');

// 2. Keybinding namespace & prefs checks
const extSrc = readText('extension.js');
const prefsSrc = readText('prefs.js');
const schemaXml = readText('schemas/org.gnome.shell.extensions.quickspot.gschema.xml');
assert(schemaXml.includes('name="quickspot-toggle-shortcut"'), 'schema defines unique quickspot-toggle-shortcut key');
assert(extSrc.includes("'quickspot-toggle-shortcut'"), 'extension.js registers unique keybinding');
assert(prefsSrc.includes("'quickspot-toggle-shortcut'"), 'prefs.js edits unique keybinding');
assert(!prefsSrc.includes('accelerator_name_with_keycode'), 'must not serialize raw hardware keycode');
assert(prefsSrc.includes('Gtk.accelerator_valid') && prefsSrc.includes('Gtk.accelerator_name('), 'uses standard GTK accelerator validation');
assert(prefsSrc.includes('show_apply_button: true') && prefsSrc.includes("connect('apply'"), 'proxy row uses Adw.EntryRow apply button');
assert(prefsSrc.includes('PropagationPhase.CAPTURE'), 'shortcut key controller captures before row activation');
assert(prefsSrc.includes('hasPrimaryShortcutModifier'), 'rejects bare unmodified or Shift-only shortcuts');

// 3. IME safety & CSS checks
const popupSrc = readText('lib/popup.js');
assert(!popupSrc.includes("connect('captured-event'"), 'must not intercept keys in capture phase before IME');
assert(popupSrc.includes('has_preedit()') && popupSrc.includes('hasPreedit'), 'checks IME preedit');
assert(popupSrc.includes('activatable = false'), 'disables ClutterText activatable');

const cssSrc = readText('stylesheet.css');
assert(!cssSrc.includes('min-width: 340px'), '.quickspot-scroll must not force 340px min-width');

// 4. EGO hygiene: zero module-scope Gio.Settings in providers.js, zero _promisify, raw status_code in extras.js
const providersSrc = readText('lib/providers.js');
assert(!providersSrc.includes('new Gio.Settings'), 'providers.js must not instantiate module-scope Gio.Settings');
assert(providersSrc.includes('resolveVisibleShellApp'), 'providers.js resolves visible Shell.App from get_installed() and search()');
const extrasSrc = readText('lib/extras.js');
assert(extrasSrc.includes('msg.status_code') && !extrasSrc.includes('msg.get_status()'), 'extras.js reads raw numeric status_code for HTTP 429 safety');

for (const rel of ['extension.js', 'prefs.js', 'lib/i18n.js', 'lib/gioAsync.js', 'lib/popup.js', 'lib/fileSearch.js', 'lib/extras.js', 'lib/frecency.js', 'lib/dbusProviders.js', 'lib/providers.js', 'lib/searchUtils.js'])
    assert(!readText(rel).includes('_promisify'), `${rel} must not call Gio._promisify`);

console.log('test_prefs_and_packaging PASSED');
