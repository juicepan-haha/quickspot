// Native GNOME 51 D-Bus SearchProvider2 client (zero Overview touching).
// Respects org.gnome.desktop.search-providers, DefaultDisabled, AutoStart, and per-result GIcon/pixbuf metas.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {_} from './i18n.js';
import {filterAndSortProviderDefs} from './searchUtils.js';

const SKIP_DESKTOP_IDS = new Set([
    'org.gnome.Nautilus.desktop',
    'org.gnome.Calculator.desktop',
    'org.gnome.Settings.desktop',
]);

const MAX_PER_PROVIDER = 3;
const DBUS_TIMEOUT_MS = 1200;

function createResultIconActor(size, meta, provider) {
    let gicon = null;
    try {
        if (meta.icon) {
            gicon = Gio.Icon.deserialize(meta.icon);
        } else if (meta.gicon) {
            const giconStr = meta.gicon.deepUnpack?.() ?? '';
            if (giconStr)
                gicon = Gio.Icon.new_for_string(giconStr);
        } else if (meta['icon-data']) {
            const unpacked = meta['icon-data'].deepUnpack?.();
            if (Array.isArray(unpacked) && unpacked.length >= 7) {
                const [width, height, rowStride, hasAlpha, bitsPerSample, , data] = unpacked;
                gicon = Shell.util_create_pixbuf_from_data(
                    data,
                    GdkPixbuf.Colorspace.RGB,
                    hasAlpha,
                    bitsPerSample,
                    width,
                    height,
                    rowStride,
                );
            }
        }
    } catch {
        gicon = null;
    }

    if (gicon)
        return new St.Icon({gicon, icon_size: size});
    if (provider.app)
        return provider.app.create_icon_texture(size);
    return null;
}

export class DBusSearchManager {
    constructor() {
        this._providers = [];
        this._loaded = false;

        this._searchSettings = null;
        this._searchSettingsId = 0;
        try {
            this._searchSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
            this._searchSettingsId = this._searchSettings.connect('changed', () => {
                this._loaded = false;
            });
        } catch {
            this._searchSettings = null;
        }

        this._appSystem = Shell.AppSystem.get_default();
        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._loaded = false;
        });
    }

    destroy() {
        if (this._searchSettings && this._searchSettingsId) {
            this._searchSettings.disconnect(this._searchSettingsId);
            this._searchSettingsId = 0;
        }
        this._searchSettings = null;

        if (this._appSystem && this._installedChangedId) {
            this._appSystem.disconnect(this._installedChangedId);
            this._installedChangedId = 0;
        }
        this._appSystem = null;
        this._providers = [];
        this._loaded = false;
    }

    _readSearchConfig() {
        if (!this._searchSettings) {
            return {
                disableExternal: false,
                disabled: [],
                enabled: [],
                sortOrder: [],
            };
        }
        return {
            disableExternal: this._searchSettings.get_boolean('disable-external'),
            disabled: this._searchSettings.get_strv('disabled'),
            enabled: this._searchSettings.get_strv('enabled'),
            sortOrder: this._searchSettings.get_strv('sort-order'),
        };
    }

    _ensureLoaded() {
        if (this._loaded)
            return;
        this._loaded = true;
        this._providers = [];

        const cfg = this._readSearchConfig();
        if (cfg.disableExternal)
            return;

        const dataDirs = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()];
        const dirs = [...new Set(dataDirs.map(d => GLib.build_filenamev([d, 'gnome-shell', 'search-providers'])))];

        const seen = new Set();
        const appSystem = this._appSystem || Shell.AppSystem.get_default();
        const rawDefs = [];

        for (const dirPath of dirs) {
            if (!GLib.file_test(dirPath, GLib.FileTest.IS_DIR))
                continue;

            let iter = null;
            try {
                const dir = Gio.File.new_for_path(dirPath);
                iter = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
                let info;
                while ((info = iter.next_file(null)) !== null) {
                    const name = info.get_name();
                    if (!name.endsWith('.ini'))
                        continue;

                    const fullPath = GLib.build_filenamev([dirPath, name]);
                    const keyFile = new GLib.KeyFile();
                    try {
                        keyFile.load_from_file(fullPath, GLib.KeyFileFlags.NONE);
                        const group = 'Shell Search Provider';
                        const desktopId = keyFile.get_string(group, 'DesktopId');
                        const busName = keyFile.get_string(group, 'BusName');
                        const objectPath = keyFile.get_string(group, 'ObjectPath');
                        const versionStr = keyFile.has_key(group, 'Version')
                            ? keyFile.get_string(group, 'Version')
                            : '1';
                        const verNum = Number.parseInt(versionStr, 10) || 1;

                        if (verNum < 2 || SKIP_DESKTOP_IDS.has(desktopId) || seen.has(objectPath))
                            continue;

                        const app = appSystem.lookup_app(desktopId);
                        if (!app)
                            continue;

                        seen.add(objectPath);

                        let defaultEnabled = true;
                        if (keyFile.has_key(group, 'DefaultDisabled')) {
                            try {
                                defaultEnabled = !keyFile.get_boolean(group, 'DefaultDisabled');
                            } catch {
                                defaultEnabled = true;
                            }
                        }

                        let autoStart = true;
                        if (keyFile.has_key(group, 'AutoStart')) {
                            try {
                                autoStart = keyFile.get_boolean(group, 'AutoStart');
                            } catch {
                                autoStart = true;
                            }
                        }

                        const fallbackIcon = keyFile.has_key(group, 'Icon')
                            ? keyFile.get_string(group, 'Icon')
                            : 'system-search-symbolic';

                        rawDefs.push({
                            desktopId,
                            busName,
                            objectPath,
                            app,
                            appName: app.get_name() || desktopId.replace(/\.desktop$/, ''),
                            fallbackIcon,
                            defaultEnabled,
                            autoStart,
                        });
                    } catch {
                        // Ignore malformed provider ini
                    }
                }
            } catch {
                // Ignore unreadable directory
            } finally {
                if (iter) {
                    try {
                        iter.close(null);
                    } catch {
                        // Ignore
                    }
                }
            }
        }

        this._providers = filterAndSortProviderDefs(rawDefs, cfg);
    }

    async searchAsync(query, cancellable) {
        const trimmed = query.trim();
        if (trimmed.length < 2)
            return [];

        this._ensureLoaded();
        if (this._providers.length === 0)
            return [];

        const terms = trimmed.split(/\s+/).filter(Boolean);
        const promises = this._providers.map(p => this._queryProvider(p, terms, cancellable));
        const settled = await Promise.all(promises);
        if (cancellable?.is_cancelled())
            return [];

        return settled.flat();
    }

    _dbusCall(busName, objectPath, method, params, cancellable, autoStart = true) {
        const flags = autoStart ? Gio.DBusCallFlags.NONE : Gio.DBusCallFlags.NO_AUTO_START;
        return new Promise(resolve => {
            try {
                Gio.DBus.session.call(
                    busName,
                    objectPath,
                    'org.gnome.Shell.SearchProvider2',
                    method,
                    params,
                    null,
                    flags,
                    DBUS_TIMEOUT_MS,
                    cancellable,
                    (_conn, res) => {
                        try {
                            resolve(Gio.DBus.session.call_finish(res));
                        } catch {
                            resolve(null);
                        }
                    },
                );
            } catch {
                resolve(null);
            }
        });
    }

    async _queryProvider(provider, terms, cancellable) {
        const res = await this._dbusCall(
            provider.busName,
            provider.objectPath,
            'GetInitialResultSet',
            new GLib.Variant('(as)', [terms]),
            cancellable,
            provider.autoStart,
        );
        if (!res || cancellable?.is_cancelled())
            return [];

        let ids;
        try {
            [ids] = res.deepUnpack();
        } catch {
            return [];
        }
        if (!Array.isArray(ids) || ids.length === 0)
            return [];

        const topIds = ids.slice(0, MAX_PER_PROVIDER);
        const metaRes = await this._dbusCall(
            provider.busName,
            provider.objectPath,
            'GetResultMetas',
            new GLib.Variant('(as)', [topIds]),
            cancellable,
            provider.autoStart,
        );
        if (!metaRes || cancellable?.is_cancelled())
            return [];

        let metas;
        try {
            [metas] = metaRes.deepUnpack();
        } catch {
            return [];
        }

        const results = [];
        for (const meta of metas) {
            const id = meta.id?.deepUnpack?.() ?? '';
            const name = meta.name?.deepUnpack?.() ?? '';
            const description = meta.description?.deepUnpack?.() ?? '';
            if (!id || !name)
                continue;

            results.push({
                id: `dbus:${provider.busName}:${id}`,
                group: provider.appName,
                title: name,
                subtitle: description || _('From %s').replace('%s', provider.appName),
                iconName: provider.fallbackIcon,
                createIcon: size => createResultIconActor(size, meta, provider),
                badge: provider.appName,
                previewType: 'generic',
                previewMeta: {
                    source: provider.appName,
                    detail: description || name,
                },
                activate: timestamp => {
                    this._dbusCall(
                        provider.busName,
                        provider.objectPath,
                        'ActivateResult',
                        new GLib.Variant('(sasu)', [id, terms, timestamp || global.get_current_time()]),
                        null,
                        true,
                    );
                },
            });
        }
        return results;
    }
}
