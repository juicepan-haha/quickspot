// Unified sync search orchestration for QuickSpot.
// Holds zero module-scope GObjects; lockdownSettings is passed in via ctx and owned by QuickSpotPopup.

import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {_} from './i18n.js';
import {evaluateConversion, evaluateMath} from './math.js';
import {combineMatchAndFrecency, matchScore} from './pinyin.js';
import {resolveVisibleShellApp} from './searchUtils.js';

const MAX_APPS = 7;
const MAX_WINDOWS = 4;

const SEARCH_ENGINES = {
    google: {name: () => 'Google', url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}`},
    bing: {name: () => 'Bing', url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}`},
    duckduckgo: {name: () => 'DuckDuckGo', url: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`},
    baidu: {name: () => _('Baidu'), url: q => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`},
};

function isLockedDown(lockdownSettings, key) {
    if (!lockdownSettings || !key)
        return false;
    try {
        return lockdownSettings.get_boolean(key);
    } catch {
        return false;
    }
}

function runSystemAction(canGetter, activateName, fallbackCmd) {
    try {
        const sa = SystemActions.getDefault();
        if (sa[canGetter]) {
            sa[activateName]();
            return;
        }
    } catch (e) {
        console.warn(`[QuickSpot] SystemActions.${activateName} failed:`, e.message);
    }
    if (fallbackCmd)
        GLib.spawn_command_line_async(fallbackCmd);
}

const SETTINGS_PANELS = [
    {panel: 'wifi', title: () => _('Wi-Fi Settings'), subtitle: () => _('Wireless networks and hotspot'), icon: 'network-wireless-symbolic', keywords: ['wifi', 'wi-fi', 'wlan', '无线', '网络']},
    {panel: 'bluetooth', title: () => _('Bluetooth Settings'), subtitle: () => _('Manage Bluetooth devices and pairing'), icon: 'bluetooth-active-symbolic', keywords: ['bluetooth', 'bt', '蓝牙', 'lanya']},
    {panel: 'network', title: () => _('Network Settings'), subtitle: () => _('Wired network, VPN, and proxy'), icon: 'network-wired-symbolic', keywords: ['network', 'vpn', 'proxy', '网络', '代理', 'wangluo']},
    {panel: 'display', title: () => _('Display Settings'), subtitle: () => _('Resolution, scaling, refresh rate, and Night Light'), icon: 'video-display-symbolic', keywords: ['display', 'monitor', 'screen', 'resolution', 'scale', '显示', '显示器', '屏幕', '分辨率', '缩放', 'xianshi']},
    {panel: 'sound', title: () => _('Sound Settings'), subtitle: () => _('Volume, input/output devices, and alert sounds'), icon: 'audio-volume-high-symbolic', keywords: ['sound', 'audio', 'volume', 'mic', '声音', '音量', '音频', 'shengyin']},
    {panel: 'power', title: () => _('Power Settings'), subtitle: () => _('Power modes, screen blanking, and battery'), icon: 'battery-good-symbolic', keywords: ['power', 'battery', '电源', '电池', '性能', 'dianyuan']},
    {panel: 'appearance', title: () => _('Appearance & Wallpaper'), subtitle: () => _('Light/Dark style, accent color, and background'), icon: 'preferences-desktop-appearance-symbolic', keywords: ['appearance', 'wallpaper', 'theme', 'dark', 'light', '外观', '壁纸', '主题', '深色', '浅色', 'waiguan']},
    {panel: 'keyboard', title: () => _('Keyboard & Shortcuts'), subtitle: () => _('Input sources and custom keyboard shortcuts'), icon: 'input-keyboard-symbolic', keywords: ['keyboard', 'shortcut', 'input', '键盘', '快捷键', '输入法', 'jianpan']},
    {panel: 'mouse', title: () => _('Mouse & Touchpad'), subtitle: () => _('Pointer speed, natural scrolling, and gestures'), icon: 'input-mouse-symbolic', keywords: ['mouse', 'touchpad', '鼠标', '触摸板', 'shubiao']},
    {panel: 'notifications', title: () => _('Notifications'), subtitle: () => _('Do Not Disturb and application notifications'), icon: 'preferences-system-notifications-symbolic', keywords: ['notifications', 'dnd', '通知', '免打扰', 'tongzhi']},
    {panel: 'applications', title: () => _('Apps & Default Handlers'), subtitle: () => _('Manage app permissions and default applications'), icon: 'view-app-grid-symbolic', keywords: ['applications', 'default apps', '应用', '默认应用', 'yingyong']},
    {panel: 'privacy', title: () => _('Privacy & Security'), subtitle: () => _('Screen lock, location, and file history'), icon: 'preferences-system-privacy-symbolic', keywords: ['privacy', 'security', '隐私', '安全', 'yinsi']},
    {panel: 'multitasking', title: () => _('Multitasking & Workspaces'), subtitle: () => _('Hot corner, active screen edges, and workspaces'), icon: 'preferences-desktop-workspaces-symbolic', keywords: ['multitasking', 'workspace', '多任务', '工作区']},
    {panel: 'system', title: () => _('System & About'), subtitle: () => _('Date & time, region, users, and device info'), icon: 'computer-symbolic', keywords: ['system', 'about', 'date', 'time', 'users', '系统', '关于', '时间', '用户', 'xitong']},
];

const SYSTEM_ACTIONS = [
    {
        id: 'sys:settings',
        keywords: ['settings', 'control center', 'preferences', '设置', '系统设置', 'shezhi', 'sz'],
        title: () => _('System Settings'),
        subtitle: () => _('Open GNOME Control Center'),
        iconName: 'preferences-system-symbolic',
        badge: () => _('System'),
        activate: timestamp => spawnWithActivation('gnome-control-center', timestamp),
    },
    {
        id: 'sys:screenshot',
        keywords: ['screenshot', 'capture', '截图', '截屏', 'jietu'],
        title: () => _('Screenshot / Screencast'),
        subtitle: () => _('Open GNOME interactive screenshot UI'),
        iconName: 'applets-screenshooter-symbolic',
        badge: () => _('System'),
        activate: () => Main.screenshotUI?.open?.(),
    },
    {
        id: 'sys:lock',
        keywords: ['lock', 'lock screen', '锁屏', '锁定', 'suoping'],
        title: () => _('Lock Screen'),
        subtitle: () => _('Lock the current session immediately'),
        iconName: 'system-lock-screen-symbolic',
        badge: () => _('System'),
        lockdownKey: 'disable-lock-screen',
        activate: () => runSystemAction('canLockScreen', 'activateLockScreen', null),
    },
    {
        id: 'sys:suspend',
        keywords: ['suspend', 'sleep', '休眠', '挂起', '睡眠', 'shuimian'],
        title: () => _('Suspend / Sleep'),
        subtitle: () => _('Put the computer into low-power sleep mode'),
        iconName: 'weather-clear-night-symbolic',
        badge: () => _('System'),
        activate: () => runSystemAction('canSuspend', 'activateSuspend', 'systemctl suspend'),
    },
    {
        id: 'sys:logout',
        keywords: ['logout', 'sign out', '注销', '退出登录', 'zhuxiao'],
        title: () => _('Log Out'),
        subtitle: () => _('Open the log out confirmation dialog'),
        iconName: 'system-log-out-symbolic',
        badge: () => _('System'),
        lockdownKey: 'disable-log-out',
        activate: () => runSystemAction('canLogout', 'activateLogout', 'gnome-session-quit --logout'),
    },
    {
        id: 'sys:reboot',
        keywords: ['reboot', 'restart', '重启', 'chongqi'],
        title: () => _('Restart'),
        subtitle: () => _('Open the restart confirmation dialog'),
        iconName: 'system-reboot-symbolic',
        badge: () => _('System'),
        activate: () => runSystemAction('canRestart', 'activateRestart', 'gnome-session-quit --reboot'),
    },
    {
        id: 'sys:poweroff',
        keywords: ['shutdown', 'poweroff', 'power off', '关机', 'guanji'],
        title: () => _('Power Off'),
        subtitle: () => _('Open the power off confirmation dialog'),
        iconName: 'system-shutdown-symbolic',
        badge: () => _('System'),
        activate: () => runSystemAction('canPowerOff', 'activatePowerOff', 'gnome-session-quit --power-off'),
    },
    {
        id: 'sys:trash',
        keywords: ['trash', 'empty trash', '回收站', '清空回收站', 'huishouzhan'],
        title: () => _('Open Trash'),
        subtitle: () => _('View Trash in the file manager'),
        iconName: 'user-trash-symbolic',
        badge: () => _('System'),
        activate: () => Gio.AppInfo.launch_default_for_uri('trash:///', null),
    },
];

function spawnWithActivation(cmd, timestamp, inTerminal = false) {
    const flags = inTerminal ? Gio.AppInfoCreateFlags.NEEDS_TERMINAL : Gio.AppInfoCreateFlags.NONE;
    try {
        const appInfo = Gio.AppInfo.create_from_commandline(cmd, null, flags);
        const ctx = global.create_app_launch_context(timestamp || global.get_current_time(), -1);
        appInfo.launch([], ctx);
    } catch (e) {
        if (inTerminal)
            throw e;
        GLib.spawn_command_line_async(cmd);
    }
}

function searchOpenWindows(query) {
    const results = [];
    const tracker = Shell.WindowTracker.get_default();
    const actors = global.get_window_actors();

    for (const actor of actors) {
        const win = actor.meta_window;
        if (!win || win.is_skip_taskbar())
            continue;
        const winType = win.get_window_type();
        if (winType !== Meta.WindowType.NORMAL && winType !== Meta.WindowType.DIALOG)
            continue;

        const title = win.get_title() || '';
        const app = tracker.get_window_app(win);
        const appName = app ? app.get_name() : '';

        const score = Math.max(matchScore(query, title), matchScore(query, appName) * 0.9);
        if (score <= 0)
            continue;

        const ws = win.get_workspace();
        const wsIndex = ws ? ws.index() + 1 : 1;
        const wsLabel = _('Workspace %d').replace('%d', String(wsIndex));

        results.push({
            score,
            item: {
                id: `win:${win.get_id()}`,
                group: _('Open Windows'),
                title: title || appName || _('Untitled Window'),
                subtitle: `${appName ? `${appName} · ` : ''}${wsLabel}`,
                createIcon: app ? size => app.create_icon_texture(size) : null,
                iconName: 'focus-windows-symbolic',
                badge: _('Window #%d').replace('%d', String(wsIndex)),
                previewType: 'window',
                previewMeta: {
                    title: title || appName,
                    appName,
                    workspace: wsIndex,
                },
                activate: timestamp => Main.activateWindow(win, timestamp),
            },
        });
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, MAX_WINDOWS).map(r => r.item);
}

function searchApplications(query, frecency) {
    const appSystem = Shell.AppSystem.get_default();
    const scored = new Map();

    try {
        const groups = GioUnix.DesktopAppInfo.search(query);
        groups.forEach((group, groupIdx) => {
            const base = Math.max(50, 95 - groupIdx * 12);
            for (const desktopId of group) {
                const app = resolveVisibleShellApp(appSystem, appSystem.lookup_app(desktopId));
                if (!app)
                    continue;
                const boost = frecency.score(`app:${desktopId}`) * 0.6;
                const prev = scored.get(desktopId);
                if (!prev || base + boost > prev.score)
                    scored.set(desktopId, {app, score: base + boost});
            }
        });
    } catch (e) {
        console.error('[QuickSpot] App search error:', e);
    }

    try {
        for (const appInfo of appSystem.get_installed()) {
            const app = resolveVisibleShellApp(appSystem, appInfo);
            if (!app)
                continue;
            const id = app.get_id();
            const name = app.get_name() || '';
            const desc = app.get_description() || '';
            const s = Math.max(matchScore(query, name, true), matchScore(query, desc, false) * 0.6);
            if (s <= 0)
                continue;
            const total = combineMatchAndFrecency(s, frecency.score(`app:${id}`));
            const prev = scored.get(id);
            if (!prev || total > prev.score)
                scored.set(id, {app, score: total});
        }
    } catch {
        // Ignore
    }

    const sorted = Array.from(scored.values()).sort((a, b) => b.score - a.score);
    return sorted.slice(0, MAX_APPS).map(({app}) => makeAppResult(app, _('App'), _('Applications'), frecency));
}

function makeAppResult(app, badge, group, frecency) {
    const id = app.get_id();
    const info = app.get_app_info?.();
    const exec = info?.get_executable?.() || '';
    const count = frecency.getCount(`app:${id}`);

    return {
        id: `app:${id}`,
        group,
        title: app.get_name(),
        subtitle: app.get_description() || exec,
        createIcon: size => app.create_icon_texture(size),
        iconName: 'application-x-executable-symbolic',
        badge,
        previewType: 'app',
        previewMeta: {
            name: app.get_name(),
            description: app.get_description() || _('Desktop Application'),
            desktopId: id,
            exec,
            count,
        },
        secondaryHint: _('Ctrl+Enter New window'),
        activate: timestamp => {
            frecency.record(`app:${id}`);
            const windows = typeof app.get_windows === 'function'
                ? app.get_windows().filter(w => !w.is_skip_taskbar())
                : [];
            if (windows.length > 0)
                Main.activateWindow(windows[0], timestamp);
            else if (typeof app.activate_full === 'function')
                app.activate_full(-1, timestamp);
            else
                app.launch?.([], global.create_app_launch_context(timestamp, -1));
        },
        secondaryActivate: timestamp => {
            frecency.record(`app:${id}`);
            if (typeof app.open_new_window === 'function')
                app.open_new_window(-1);
            else
                app.launch?.([], global.create_app_launch_context(timestamp, -1));
        },
    };
}

function makeWebSearchResult(term, engineKey) {
    const engine = SEARCH_ENGINES[engineKey] || SEARCH_ENGINES.google;
    const engineName = engine.name();
    const url = engine.url(term);
    return {
        id: `web:${engineKey}:${term}`,
        group: _('Web Search'),
        title: _('Search %s for: %q').replace('%s', engineName).replace('%q', term),
        subtitle: url,
        iconName: 'web-browser-symbolic',
        badge: engineName,
        previewType: 'bookmark',
        previewMeta: {
            title: _('Search %s for: %q').replace('%s', engineName).replace('%q', term),
            url,
            browser: _('Default Browser'),
        },
        activate: timestamp => {
            try {
                const ctx = global.create_app_launch_context(timestamp, -1);
                Gio.AppInfo.launch_default_for_uri(url, ctx);
            } catch (e) {
                console.error('[QuickSpot] Failed to open browser:', e);
            }
        },
    };
}

/**
 * Synchronous instant search results (0ms, no I/O wait).
 */
export function searchSync(rawQuery, ctx) {
    const {settings, lockdownSettings, frecency, recentFiles, clipboard, bookmarks, net} = ctx;
    const query = rawQuery.trim();
    const engineKey = settings?.get_string('search-engine') || 'google';
    const results = [];

    // 1. Empty query: show running apps + most frequently used apps
    if (!query) {
        const appSystem = Shell.AppSystem.get_default();
        const seen = new Set();

        for (const app of appSystem.get_running()) {
            const id = app.get_id();
            if (seen.has(id))
                continue;
            seen.add(id);
            results.push(makeAppResult(app, _('Running'), _('Running'), frecency));
            if (results.length >= 5)
                break;
        }

        const frequent = [];
        for (const appInfo of appSystem.get_installed()) {
            const app = resolveVisibleShellApp(appSystem, appInfo);
            if (!app)
                continue;
            const id = app.get_id();
            if (seen.has(id))
                continue;
            const sc = frecency.score(`app:${id}`);
            if (sc > 0)
                frequent.push({app, sc});
        }
        frequent.sort((a, b) => b.sc - a.sc);
        for (const {app} of frequent.slice(0, 4))
            results.push(makeAppResult(app, _('Frequent'), _('Frequent Apps'), frecency));

        return results;
    }

    // 2. Shell command mode: "> cmd"
    if (query.startsWith('>')) {
        const cmd = query.slice(1).trim();
        if (cmd) {
            results.push({
                id: `cmd:${cmd}`,
                group: _('Run Command'),
                title: cmd,
                subtitle: _('Press Enter to launch command'),
                iconName: 'utilities-terminal-symbolic',
                badge: _('Command'),
                previewType: 'generic',
                previewMeta: {source: _('Command'), detail: cmd},
                secondaryHint: _('Ctrl+Enter Run in terminal'),
                activate: timestamp => {
                    try {
                        spawnWithActivation(cmd, timestamp);
                    } catch (e) {
                        Main.notify(_('QuickSpot Command Failed'), e.message);
                    }
                },
                secondaryActivate: timestamp => {
                    try {
                        spawnWithActivation(cmd, timestamp, true);
                    } catch (e) {
                        Main.notify(_('QuickSpot Terminal Launch Failed'), e.message);
                    }
                },
            });
        }
        return results;
    }

    // 3. Direct web search mode: "? query"
    if (query.startsWith('?')) {
        const term = query.slice(1).trim();
        if (term)
            results.push(makeWebSearchResult(term, engineKey));
        return results;
    }

    // 4. Explicit clipboard mode: "cb" / "cb <filter>" / "clip <filter>"
    const clipMatch = query.match(/^(?:cb|clip|剪贴板)(?:\s+(.*))?$/i);
    if (clipMatch) {
        if (settings?.get_boolean('enable-clipboard') ?? true)
            return clipboard.search(clipMatch[1] || '', true);
        return [];
    }

    // 5. Explicit dict/translate hint while async fetch runs
    if (/^(?:dict|词典|查词|fy|tr|翻译)\s+\S/i.test(query)) {
        return [{
            id: `loading:dict:${query}`,
            group: _('Dictionary & Translation'),
            title: _('Looking up…'),
            subtitle: query,
            iconName: 'accessories-dictionary-symbolic',
            badge: _('Loading'),
            previewType: 'generic',
            previewMeta: {
                source: _('Dictionary & Translation'),
                detail: _('Querying online: %s').replace('%s', query),
            },
            activate: () => {},
        }];
    }

    // 6. Unit & currency conversion
    const conv = evaluateConversion(query, net.getCachedFxRates());
    if (conv) {
        if (conv.isCurrency)
            net.prefetchFxRates(ctx.onFxUpdated || null);
        results.push({
            id: `conv:${query}`,
            group: _('Calculator & Converter'),
            title: `= ${conv.display}`,
            subtitle: `${conv.source}  ·  ${conv.category}  ·  ${_('Press Enter to copy')}`,
            iconName: 'accessories-calculator-symbolic',
            badge: conv.isCurrency ? _('FX') : _('Convert'),
            previewType: 'math',
            previewMeta: {
                expression: conv.source,
                result: conv.display,
                category: conv.category,
            },
            activate: () => {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, conv.formatted);
                Main.notify('QuickSpot', _('Copied conversion result: %s').replace('%s', conv.display));
            },
        });
    }

    // 7. Math calculator
    const calcResult = evaluateMath(query);
    if (calcResult !== null) {
        results.push({
            id: `math:${query}`,
            group: _('Calculator & Converter'),
            title: `= ${calcResult}`,
            subtitle: `${query}  ·  ${_('Press Enter to copy')}`,
            iconName: 'accessories-calculator-symbolic',
            badge: _('Calc'),
            previewType: 'math',
            previewMeta: {
                expression: query,
                result: calcResult,
                category: _('Calculation'),
            },
            activate: () => {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, calcResult);
                Main.notify('QuickSpot', _('Copied calculation result: %s').replace('%s', calcResult));
            },
        });
    }

    // 8. Applications (with Pinyin + Frecency)
    results.push(...searchApplications(query, frecency));

    // 9. Open Windows
    results.push(...searchOpenWindows(query));

    // 10. System Settings direct sub-panels & system actions
    const settingsMatches = [];
    for (const sp of SETTINGS_PANELS) {
        const title = sp.title();
        const subtitle = sp.subtitle();
        const best = Math.max(
            matchScore(query, title),
            ...sp.keywords.map(k => matchScore(query, k)),
        );
        if (best >= 55) {
            settingsMatches.push({
                score: combineMatchAndFrecency(best, frecency.score(`panel:${sp.panel}`)),
                item: {
                    id: `panel:${sp.panel}`,
                    group: _('System Settings'),
                    title,
                    subtitle,
                    iconName: sp.icon,
                    badge: _('Settings'),
                    previewType: 'generic',
                    previewMeta: {source: _('GNOME Settings'), detail: `${title}\n${subtitle}`},
                    activate: timestamp => {
                        frecency.record(`panel:${sp.panel}`);
                        spawnWithActivation(`gnome-control-center ${sp.panel}`, timestamp);
                    },
                },
            });
        }
    }
    for (const action of SYSTEM_ACTIONS) {
        if (action.lockdownKey && isLockedDown(lockdownSettings, action.lockdownKey))
            continue;
        const title = action.title();
        const subtitle = action.subtitle();
        const best = Math.max(
            matchScore(query, title),
            ...action.keywords.map(k => matchScore(query, k)),
        );
        if (best >= 55) {
            settingsMatches.push({
                score: combineMatchAndFrecency(best, frecency.score(action.id)),
                item: {
                    id: action.id,
                    group: _('System Settings'),
                    title,
                    subtitle,
                    iconName: action.iconName,
                    badge: action.badge(),
                    previewType: 'generic',
                    previewMeta: {source: _('System Action'), detail: `${title}\n${subtitle}`},
                    activate: timestamp => {
                        frecency.record(action.id);
                        action.activate(timestamp);
                    },
                },
            });
        }
    }
    settingsMatches.sort((a, b) => b.score - a.score);
    results.push(...settingsMatches.slice(0, 4).map(m => m.item));

    // 11. Recent files
    results.push(...recentFiles.search(query.toLowerCase()));

    // 12. Browser bookmarks
    if (settings?.get_boolean('enable-bookmarks') ?? true)
        results.push(...bookmarks.search(query));

    // 13. Clipboard history matches (for >= 2 char queries)
    if ((settings?.get_boolean('enable-clipboard') ?? true) && query.length >= 2)
        results.push(...clipboard.search(query, false));

    // 14. Web search fallback if nothing matched synchronously
    if (results.length === 0)
        results.push(makeWebSearchResult(query, engineKey));

    return results;
}
