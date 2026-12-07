// Pure search, layout, modal security, and keyboard shortcut policy helpers.
// Kept free of gi://Shell / gi://St imports so every policy is directly unit-testable in standalone GJS.

import GLib from 'gi://GLib';

import {_} from './i18n.js';

export function resolveVisibleShellApp(appSystem, candidate) {
    if (!candidate)
        return null;
    let id;
    try {
        id = candidate.get_id?.();
    } catch {
        return null;
    }
    if (!id)
        return null;

    const directInfo = typeof candidate.should_show === 'function'
        ? candidate
        : candidate.get_app_info?.();
    if (directInfo && typeof directInfo.should_show === 'function' && !directInfo.should_show())
        return null;

    const shellApp = typeof candidate.get_windows === 'function'
        ? candidate
        : appSystem?.lookup_app?.(id) ?? null;
    if (!shellApp)
        return null;

    const appInfo = shellApp.get_app_info?.();
    if (appInfo && typeof appInfo.should_show === 'function' && !appInfo.should_show())
        return null;

    return shellApp;
}

export function hasPrimaryShortcutModifier(mask, shiftMask) {
    return (mask & ~shiftMask) !== 0;
}

export function migrateLegacyShortcut(
    settings,
    newKey = 'quickspot-toggle-shortcut',
    oldKey = 'toggle-shortcut',
) {
    if (!settings)
        return false;
    try {
        if (settings.get_user_value(newKey) !== null)
            return false;
        if (settings.get_user_value(oldKey) === null)
            return false;
        settings.set_strv(newKey, settings.get_strv(oldKey));
        return true;
    } catch {
        return false;
    }
}

export function formatShortcut(arr) {
    if (!Array.isArray(arr) || arr.length === 0 || !arr[0])
        return _('Disabled');

    const accel = arr[0];
    const mods = [];
    const modRe = /<([^>]+)>/g;
    let m;
    while ((m = modRe.exec(accel)) !== null) {
        const name = m[1].toLowerCase();
        let label = null;
        if (name === 'primary' || name === 'control' || name === 'ctrl')
            label = 'Ctrl';
        else if (name === 'alt' || name === 'mod1')
            label = 'Alt';
        else if (name === 'super' || name === 'meta' || name === 'mod4')
            label = 'Super';
        else if (name === 'shift')
            label = 'Shift';
        if (label && !mods.includes(label))
            mods.push(label);
    }

    const order = ['Super', 'Ctrl', 'Alt', 'Shift'];
    mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));

    const keyName = accel.replace(/<[^>]+>/g, '');
    const key = keyName.length === 1
        ? keyName.toUpperCase()
        : keyName.charAt(0).toUpperCase() + keyName.slice(1);

    return [...mods, key].join('+');
}

export function filterAndSortProviderDefs(defs, cfg = {}) {
    if (!Array.isArray(defs) || cfg.disableExternal)
        return [];

    const disabled = new Set(cfg.disabled || []);
    const enabled = new Set(cfg.enabled || []);
    const sortOrder = Array.isArray(cfg.sortOrder) ? cfg.sortOrder : [];

    const filtered = defs.filter(provider => {
        if (!provider?.desktopId)
            return false;
        if (provider.defaultEnabled)
            return !disabled.has(provider.desktopId);
        return enabled.has(provider.desktopId);
    });

    filtered.sort((a, b) => {
        const idxA = sortOrder.indexOf(a.desktopId);
        const idxB = sortOrder.indexOf(b.desktopId);

        if (idxA === -1 && idxB === -1) {
            const nameA = a.appName || a.desktopId;
            const nameB = b.appName || b.desktopId;
            return GLib.utf8_collate(nameA, nameB);
        }
        if (idxA === -1)
            return 1;
        if (idxB === -1)
            return -1;
        return idxA - idxB;
    });

    return filtered;
}

export function canOpenFromActionMode(isOpen, currentActionMode, allowedOpenMask) {
    if (isOpen)
        return true;
    return (currentActionMode & allowedOpenMask) !== 0;
}

export function computePanelDimensions(configuredWidth, showPreview, monitorWidth, monitorHeight) {
    const safeMonitorW = Math.max(640, Number(monitorWidth) || 1920);
    const safeMonitorH = Math.max(480, Number(monitorHeight) || 1080);

    const clampedCfg = Math.max(560, Math.min(1100, Number(configuredWidth) || 820));
    const maxAllowedW = Math.max(480, Math.floor(safeMonitorW * 0.88));
    const panelWidth = Math.min(clampedCfg, maxAllowedW);

    let previewWidth = 0;
    if (showPreview) {
        previewWidth = panelWidth < 740
            ? Math.max(220, Math.min(300, Math.floor(panelWidth * 0.41)))
            : 310;
    }

    const maxBodyHeight = Math.min(460, Math.max(240, Math.floor(safeMonitorH * 0.57)));
    return {panelWidth, previewWidth, maxBodyHeight};
}

export function classifyShortcutKey(keyval, state, C) {
    const modMask = C.CONTROL_MASK | C.SHIFT_MASK | C.MOD1_MASK | C.SUPER_MASK;
    const mods = state & modMask;

    if (keyval === C.KEY_Escape)
        return {action: 'close'};

    if (mods === C.CONTROL_MASK) {
        const stdDigit = C.DIGITS.indexOf(keyval);
        if (stdDigit !== -1)
            return {action: 'digit', digitIndex: stdDigit};

        const kpDigit = C.KP_DIGITS.indexOf(keyval);
        if (kpDigit !== -1)
            return {action: 'digit', digitIndex: kpDigit};

        if (keyval === C.KEY_n)
            return {action: 'move_down'};
        if (keyval === C.KEY_p)
            return {action: 'move_up'};
        if (keyval === C.KEY_Return || keyval === C.KEY_KP_Enter)
            return {action: 'activate', secondary: true};
    }

    if (mods === 0) {
        if (keyval === C.KEY_Down || keyval === C.KEY_Tab)
            return {action: 'move_down'};
        if (keyval === C.KEY_Up || keyval === C.KEY_ISO_Left_Tab)
            return {action: 'move_up'};
        if (keyval === C.KEY_Return || keyval === C.KEY_KP_Enter)
            return {action: 'activate', secondary: false};
    }

    if (mods === C.SHIFT_MASK) {
        if (keyval === C.KEY_ISO_Left_Tab || keyval === C.KEY_Tab)
            return {action: 'move_up'};
    }

    return {action: null};
}
