import {initTranslator} from '../lib/i18n.js';
import {
    filterAndSortProviderDefs,
    canOpenFromActionMode,
    computePanelDimensions,
    classifyShortcutKey,
    hasPrimaryShortcutModifier,
    formatShortcut,
    migrateLegacyShortcut,
    resolveVisibleShellApp,
} from '../lib/searchUtils.js';

function assert(cond, msg) {
    if (!cond)
        throw new Error(`ASSERTION FAILED: ${msg}`);
}

// 1. D-Bus SearchProvider2 GNOME Settings filtering & sort-order
const defs = [
    {desktopId: 'firefox.desktop', appName: 'Firefox', defaultEnabled: true, autoStart: false},
    {desktopId: 'org.gnome.Boxes.desktop', appName: 'Boxes', defaultEnabled: false, autoStart: true},
    {desktopId: 'org.gnome.Characters.desktop', appName: 'Characters', defaultEnabled: true, autoStart: true},
    {desktopId: 'org.gnome.clocks.desktop', appName: 'Clocks', defaultEnabled: true, autoStart: true},
];
assert(
    filterAndSortProviderDefs(defs, {disableExternal: true, disabled: [], enabled: [], sortOrder: []}).length === 0,
    'disable-external blocks all remote providers',
);
const active = filterAndSortProviderDefs(defs, {
    disableExternal: false,
    disabled: ['org.gnome.clocks.desktop'],
    enabled: [],
    sortOrder: ['org.gnome.Characters.desktop'],
});
assert(
    active.map(p => p.desktopId).join(',') === 'org.gnome.Characters.desktop,firefox.desktop',
    'filters DefaultDisabled & disabled list, respects sort-order first then alphabetical',
);

// 2. Modal security boundary
assert(canOpenFromActionMode(false, 4, 1 | 2) === false, 'must NOT open when another SYSTEM_MODAL is active');
assert(canOpenFromActionMode(true, 4, 1 | 2) === true, 'may toggle-close when QuickSpot itself is open');
assert(canOpenFromActionMode(false, 1, 1 | 2) === true, 'opens in NORMAL mode');

// 3. Full panel-width range
const narrowWithPreview = computePanelDimensions(600, true, 1920, 1080);
assert(narrowWithPreview.panelWidth === 600, 'honors 600px even when preview is enabled');
assert(narrowWithPreview.previewWidth >= 220 && narrowWithPreview.previewWidth <= 260, 'scales preview width proportionally');
const wideNoPreview = computePanelDimensions(960, false, 1920, 1080);
assert(wideNoPreview.panelWidth === 960, 'honors 960px even when preview is disabled');

// 4. Exact modifier matching + Keypad digits
const C = {
    CONTROL_MASK: 1 << 2,
    SHIFT_MASK: 1 << 0,
    MOD1_MASK: 1 << 3,
    SUPER_MASK: 1 << 26,
    KEY_Escape: 0xff1b,
    KEY_Down: 0xff54,
    KEY_Up: 0xff52,
    KEY_Tab: 0xff09,
    KEY_ISO_Left_Tab: 0xfe20,
    KEY_Return: 0xff0d,
    KEY_KP_Enter: 0xff8d,
    KEY_n: 0x6e,
    KEY_p: 0x70,
    DIGITS: [0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39],
    KP_DIGITS: [0xffb1, 0xffb2, 0xffb3, 0xffb4, 0xffb5, 0xffb6, 0xffb7, 0xffb8, 0xffb9],
};
assert(classifyShortcutKey(0x31, C.CONTROL_MASK, C).action === 'digit', 'Ctrl+1 triggers digit 0');
assert(classifyShortcutKey(0xffb2, C.CONTROL_MASK, C).digitIndex === 1, 'Ctrl+KP_2 triggers digit 1');
assert(classifyShortcutKey(0x31, C.CONTROL_MASK | C.MOD1_MASK, C).action === null, 'Ctrl+Alt+1 ignored');
assert(classifyShortcutKey(0xff0d, C.CONTROL_MASK, C).secondary === true, 'Ctrl+Enter secondary activate');

// 5. Global shortcut modifier guard, i18n bridge, and legacy migration
assert(hasPrimaryShortcutModifier(0, C.SHIFT_MASK) === false, 'unmodified key rejected');
assert(hasPrimaryShortcutModifier(C.SHIFT_MASK, C.SHIFT_MASK) === false, 'Shift-only rejected');
assert(hasPrimaryShortcutModifier(C.CONTROL_MASK, C.SHIFT_MASK) === true, 'Ctrl accepted');
assert(formatShortcut(['<Primary>space']) === 'Ctrl+Space', 'formats <Primary>space');
assert(formatShortcut([]) === 'Disabled', 'English default when no translator injected');
initTranslator(s => (s === 'Disabled' ? '未设置' : s));
assert(formatShortcut([]) === '未设置', 'uses injected gettext translator');
initTranslator(null);

const store = {'toggle-shortcut': ['<Alt>space']};
const fakeSettings = {
    get_user_value: k => (k in store ? store[k] : null),
    get_strv: k => store[k] || [],
    set_strv: (k, v) => { store[k] = v; },
};
assert(migrateLegacyShortcut(fakeSettings) === true, 'migrates legacy toggle-shortcut');
assert(store['quickspot-toggle-shortcut'][0] === '<Alt>space', 'preserves Alt+Space');
assert(migrateLegacyShortcut(fakeSettings) === false, 'does not overwrite migrated key');

// 6. Shell.App resolution & NoDisplay (should_show === false) filtering
{
    const fakeShellApps = new Map([
        ['com.tencent.wechat.desktop', {
            get_id: () => 'com.tencent.wechat.desktop',
            get_app_info: () => ({should_show: () => true}),
            get_windows: () => [],
            create_icon_texture: () => ({}),
        }],
        ['com.microsoft.VSCode.UrlHandler.desktop', {
            get_id: () => 'com.microsoft.VSCode.UrlHandler.desktop',
            get_app_info: () => ({should_show: () => false}),
            get_windows: () => [],
        }],
    ]);
    const fakeAppSystem = {
        lookup_app: id => fakeShellApps.get(id) || null,
    };

    // Case A: Gio.DesktopAppInfo returned by get_installed() (no get_windows / no get_app_info)
    const visibleDesktopInfo = {
        get_id: () => 'com.tencent.wechat.desktop',
        should_show: () => true,
    };
    const resolvedWeChat = resolveVisibleShellApp(fakeAppSystem, visibleDesktopInfo);
    assert(
        resolvedWeChat && typeof resolvedWeChat.get_windows === 'function',
        'resolves Gio.DesktopAppInfo via lookup_app into real Shell.App with get_windows()',
    );

    // Case B: Hidden NoDisplay=true DesktopAppInfo from get_installed()
    const hiddenDesktopInfo = {
        get_id: () => 'com.microsoft.VSCode.UrlHandler.desktop',
        should_show: () => false,
    };
    assert(
        resolveVisibleShellApp(fakeAppSystem, hiddenDesktopInfo) === null,
        'filters out NoDisplay=true DesktopAppInfo',
    );

    // Case C: Hidden NoDisplay=true Shell.App from DesktopAppInfo.search() + lookup_app()
    assert(
        resolveVisibleShellApp(fakeAppSystem, fakeShellApps.get('com.microsoft.VSCode.UrlHandler.desktop')) === null,
        'filters out NoDisplay=true Shell.App from native search',
    );

    // Case D: Broken desktop file whose get_id() throws
    const badInfo = {get_id: () => { throw new Error('invalid encoding'); }};
    assert(resolveVisibleShellApp(fakeAppSystem, badInfo) === null, 'safely ignores malformed AppInfo');
}

console.log('test_providers_and_ui_logic PASSED');
