// Lightweight gettext bridge usable across GNOME Shell, GTK4 prefs, and standalone GJS tests.

let _translate = str => str;

export function initTranslator(fn) {
    _translate = typeof fn === 'function' ? fn : (str => str);
}

export function _(str) {
    return _translate(str);
}
