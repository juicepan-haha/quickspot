// Browser bookmarks, privacy-gated clipboard history, dictionary/translation, and live FX rates.
// Zero GNOME Shell UI imports so all data/network pipelines are pure Gio/GLib/Soup.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {enumerateChildrenAsync, loadContentsAsync, queryInfoAsync} from './gioAsync.js';
import {_} from './i18n.js';
import {matchScore} from './pinyin.js';

const MAX_CLIPBOARD_ITEMS = 40;
const MAX_BOOKMARK_RESULTS = 6;
const FX_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', {fatal: false}).decode(bytes);
}

function createLaunchContext(timestamp) {
    if (typeof global !== 'undefined' && global.create_app_launch_context)
        return global.create_app_launch_context(timestamp, -1);
    return null;
}

// --- Clipboard History Store ---

export class ClipboardStore {
    constructor(options = {}) {
        this._copyText = options.copyText || (() => {});
        this._notify = options.notify || (() => {});
        this._connectSelection = options.connectSelection || null;
        this._indicatorCachePath = options.indicatorCachePath || GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            'clipboard-indicator@tudmotu.com',
            'registry.txt',
        ]);

        this._enabled = false;
        this._disconnectSelection = null;
        this._memoryItems = [];
        this._externalItems = [];
        this._lastExtMtime = '';
        this._refreshPromise = null;
    }

    setEnabled(enabled) {
        const want = Boolean(enabled);
        if (!want) {
            this._enabled = false;
            if (this._disconnectSelection) {
                try {
                    this._disconnectSelection();
                } catch {
                    // Ignore disconnect errors
                }
                this._disconnectSelection = null;
            }
            this._memoryItems = [];
            this._externalItems = [];
            this._lastExtMtime = '';
            return;
        }

        if (this._enabled)
            return;

        this._enabled = true;
        if (!this._disconnectSelection && this._connectSelection) {
            try {
                this._disconnectSelection = this._connectSelection(text => {
                    if (!this._enabled || !text || !text.trim())
                        return;
                    this._pushMemory(text);
                });
            } catch {
                this._disconnectSelection = null;
            }
        }
        this.refreshExternalAsync();
    }

    start() {
        this.setEnabled(true);
    }

    stop() {
        this.setEnabled(false);
    }

    _pushMemory(text) {
        const idx = this._memoryItems.indexOf(text);
        if (idx !== -1)
            this._memoryItems.splice(idx, 1);
        this._memoryItems.unshift(text);
        if (this._memoryItems.length > MAX_CLIPBOARD_ITEMS)
            this._memoryItems.length = MAX_CLIPBOARD_ITEMS;
    }

    refreshExternalAsync() {
        if (!this._enabled)
            return Promise.resolve(false);
        if (this._refreshPromise)
            return this._refreshPromise;

        this._refreshPromise = this._doRefreshExternalAsync().finally(() => {
            this._refreshPromise = null;
        });
        return this._refreshPromise;
    }

    async _doRefreshExternalAsync() {
        try {
            const file = Gio.File.new_for_path(this._indicatorCachePath);
            const info = await queryInfoAsync(file, 'time::modified,time::modified-usec');
            if (!this._enabled)
                return false;

            if (!info) {
                const had = this._externalItems.length > 0;
                this._externalItems = [];
                this._lastExtMtime = '';
                return had;
            }

            const mtimeKey = `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;
            if (mtimeKey === this._lastExtMtime)
                return false;

            const bytes = await loadContentsAsync(file);
            if (!bytes || !this._enabled)
                return false;

            const arr = JSON.parse(decodeUtf8(bytes));
            if (!Array.isArray(arr))
                return false;

            this._externalItems = arr
                .filter(e => e && typeof e.contents === 'string' && e.contents.trim().length > 0)
                .map(e => e.contents)
                .reverse()
                .slice(0, MAX_CLIPBOARD_ITEMS);
            this._lastExtMtime = mtimeKey;
            return true;
        } catch {
            return false;
        }
    }

    getAllEntries() {
        if (!this._enabled)
            return [];

        const merged = [];
        const seen = new Set();

        for (const text of [...this._memoryItems, ...this._externalItems]) {
            if (seen.has(text))
                continue;
            seen.add(text);
            merged.push(text);
            if (merged.length >= MAX_CLIPBOARD_ITEMS)
                break;
        }
        return merged;
    }

    search(query, explicitMode = false) {
        if (!this._enabled)
            return [];

        const entries = this.getAllEntries();
        if (entries.length === 0)
            return [];

        const q = query.trim().toLowerCase();
        const limit = explicitMode ? 12 : 3;
        const results = [];

        for (let i = 0; i < entries.length; i++) {
            const text = entries[i];
            if (q && !text.toLowerCase().includes(q))
                continue;

            const singleLine = text.replace(/\s+/g, ' ').trim();
            const title = singleLine.length > 70 ? `${singleLine.slice(0, 70)}…` : singleLine;
            const charCount = text.length;

            results.push({
                id: `clip:${i}:${title.slice(0, 20)}`,
                group: _('Clipboard History'),
                title,
                subtitle: _('%d chars · Press Enter to copy').replace('%d', String(charCount)),
                iconName: 'edit-paste-symbolic',
                badge: _('Clipboard'),
                previewType: 'clipboard',
                previewText: text,
                activate: () => {
                    this._copyText(text);
                    this._notify('QuickSpot', _('Copied to clipboard'));
                },
            });
            if (results.length >= limit)
                break;
        }
        return results;
    }
}

// --- Browser Bookmarks Cache ---

function defaultBrowserRoots() {
    const home = GLib.get_home_dir();
    return [
        ['Chrome', GLib.build_filenamev([home, '.config', 'google-chrome'])],
        ['Chromium', GLib.build_filenamev([home, '.config', 'chromium'])],
        ['Brave', GLib.build_filenamev([home, '.config', 'BraveSoftware', 'Brave-Browser'])],
        ['Edge', GLib.build_filenamev([home, '.config', 'microsoft-edge'])],
        ['Vivaldi', GLib.build_filenamev([home, '.config', 'vivaldi'])],
        ['Chrome', GLib.build_filenamev([home, '.var', 'app', 'com.google.Chrome', 'config', 'google-chrome'])],
        ['Chromium', GLib.build_filenamev([home, '.var', 'app', 'org.chromium.Chromium', 'config', 'chromium'])],
        ['Brave', GLib.build_filenamev([home, '.var', 'app', 'com.brave.Browser', 'config', 'BraveSoftware', 'Brave-Browser'])],
        ['Edge', GLib.build_filenamev([home, '.var', 'app', 'com.microsoft.Edge', 'config', 'microsoft-edge'])],
    ];
}

export class BookmarksCache {
    constructor(customRoots = null) {
        this._roots = customRoots || defaultBrowserRoots();
        this._items = [];
        this._lastSig = null;
        this._refreshPromise = null;
    }

    reset() {
        this._items = [];
        this._lastSig = null;
    }

    refreshAsync() {
        if (this._refreshPromise)
            return this._refreshPromise;

        this._refreshPromise = this._doRefreshAsync().finally(() => {
            this._refreshPromise = null;
        });
        return this._refreshPromise;
    }

    async _discoverBookmarkFilesAsync() {
        const discovered = [];

        for (const [browser, rootDir] of this._roots) {
            const dirFile = Gio.File.new_for_path(rootDir);
            const children = await enumerateChildrenAsync(dirFile, 'standard::name,standard::type');
            if (children.length === 0)
                continue;

            const profileNames = children
                .filter(info => info.get_file_type() === Gio.FileType.DIRECTORY)
                .map(info => info.get_name())
                .filter(name => name === 'Default' || /^Profile \d+$/.test(name))
                .sort((a, b) => {
                    if (a === 'Default')
                        return -1;
                    if (b === 'Default')
                        return 1;
                    return a.localeCompare(b, undefined, {numeric: true});
                });

            for (const prof of profileNames) {
                const bmPath = GLib.build_filenamev([rootDir, prof, 'Bookmarks']);
                const bmFile = Gio.File.new_for_path(bmPath);
                const info = await queryInfoAsync(bmFile, 'standard::type,time::modified,time::modified-usec');
                if (!info || info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                const sig = `${bmPath}@${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;
                discovered.push({browser, bmFile, sig});
            }
        }

        return discovered;
    }

    async _doRefreshAsync() {
        try {
            const files = await this._discoverBookmarkFilesAsync();
            const combinedSig = files.map(f => f.sig).join('|');
            if (combinedSig === this._lastSig)
                return false;

            const nextItems = [];
            const seenUrls = new Set();

            for (const {browser, bmFile} of files) {
                const bytes = await loadContentsAsync(bmFile);
                if (!bytes)
                    continue;
                this._parseChromiumBookmarksBytes(browser, bytes, seenUrls, nextItems);
            }

            this._items = nextItems;
            this._lastSig = combinedSig;
            return true;
        } catch {
            return false;
        }
    }

    _parseChromiumBookmarksBytes(browser, bytes, seenUrls, targetList) {
        try {
            const json = JSON.parse(decodeUtf8(bytes));
            const roots = json?.roots;
            if (!roots || typeof roots !== 'object')
                return;

            const walk = node => {
                if (!node)
                    return;
                if (node.type === 'url' && node.url && node.name) {
                    if (!seenUrls.has(node.url)) {
                        seenUrls.add(node.url);
                        targetList.push({
                            title: node.name,
                            url: node.url,
                            browser,
                        });
                    }
                } else if (Array.isArray(node.children)) {
                    for (const child of node.children)
                        walk(child);
                }
            };

            for (const root of Object.values(roots))
                walk(root);
        } catch {
            // Ignore malformed bookmark JSON
        }
    }

    search(query) {
        const q = query.trim();
        if (q.length < 2 || this._items.length === 0)
            return [];

        const scored = [];
        for (const bm of this._items) {
            const s1 = matchScore(q, bm.title);
            const s2 = matchScore(q, bm.url) * 0.7;
            const best = Math.max(s1, s2);
            if (best > 0)
                scored.push({bm, score: best});
        }

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, MAX_BOOKMARK_RESULTS).map(({bm}) => ({
            id: `bm:${bm.url}`,
            group: _('Browser Bookmarks'),
            title: bm.title,
            subtitle: bm.url,
            iconName: 'user-bookmarks-symbolic',
            badge: bm.browser,
            previewType: 'bookmark',
            previewMeta: bm,
            activate: timestamp => {
                try {
                    Gio.AppInfo.launch_default_for_uri(bm.url, createLaunchContext(timestamp));
                } catch (e) {
                    console.error('[QuickSpot] Failed to open bookmark:', e);
                }
            },
        }));
    }
}

// --- Async Network Services (Dictionary, Translation, Live FX Rates) ---

export class NetServices {
    constructor(settings = null, options = {}) {
        this._settings = settings;
        this._copyText = options.copyText || (() => {});
        this._notify = options.notify || (() => {});
        this._customFetchJson = options.fetchJson || null;

        this._session = null;
        this._fxRates = null;
        this._fxFetchedAt = 0;
        this._fxLoading = false;
        this._fxWaiters = [];

        if (!this._customFetchJson)
            this.rebuildSession();
    }

    _resolveProxyUrl() {
        const custom = this._settings?.get_string('proxy-url')?.trim();
        if (custom)
            return custom;
        return GLib.getenv('https_proxy') ||
            GLib.getenv('HTTPS_PROXY') ||
            GLib.getenv('http_proxy') ||
            GLib.getenv('HTTP_PROXY') ||
            GLib.getenv('all_proxy') ||
            GLib.getenv('ALL_PROXY') ||
            '';
    }

    rebuildSession() {
        if (this._session) {
            this._session.abort();
            this._session = null;
        }
        const opts = {
            timeout: 8,
            user_agent: 'QuickSpot-GNOME-Extension/3.0',
        };
        const proxyUrl = this._resolveProxyUrl();
        if (proxyUrl) {
            try {
                opts.proxy_resolver = Gio.SimpleProxyResolver.new(
                    proxyUrl,
                    ['localhost', '127.0.0.1', '::1'],
                );
            } catch (e) {
                console.warn(`[QuickSpot] Invalid proxy URL "${proxyUrl}":`, e.message);
            }
        }
        this._session = new Soup.Session(opts);
    }

    destroy() {
        if (this._session) {
            this._session.abort();
            this._session = null;
        }
        this._fxWaiters = [];
        this._settings = null;
    }

    getCachedFxRates() {
        return this._fxRates;
    }

    prefetchFxRates(onUpdated = null) {
        if (this._fxRates && (Date.now() - this._fxFetchedAt) < FX_TTL_MS)
            return;

        if (typeof onUpdated === 'function')
            this._fxWaiters.push(onUpdated);

        if (this._fxLoading)
            return;

        this._fxLoading = true;
        this._requestJson('https://open.er-api.com/v6/latest/USD', null).then(data => {
            this._fxLoading = false;
            if (data?.rates && typeof data.rates === 'object') {
                this._fxRates = data.rates;
                this._fxFetchedAt = Date.now();
                const callbacks = this._fxWaiters.splice(0);
                for (const cb of callbacks) {
                    try {
                        cb();
                    } catch {
                        // Ignore callback error
                    }
                }
            } else {
                this._fxWaiters = [];
            }
        }).catch(() => {
            this._fxLoading = false;
            this._fxWaiters = [];
        });
    }

    _requestJson(url, cancellable) {
        if (this._customFetchJson)
            return this._customFetchJson(url, cancellable);
        return this._fetchJson(url, cancellable);
    }

    _fetchJson(url, cancellable) {
        return new Promise(resolve => {
            if (!this._session) {
                resolve(null);
                return;
            }
            try {
                const msg = Soup.Message.new('GET', url);
                this._session.send_and_read_async(
                    msg,
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    (sess, res) => {
                        try {
                            const bytes = sess.send_and_read_finish(res);
                            // Use raw numeric status_code so non-enum codes like HTTP 429 never throw in GJS
                            const status = msg.status_code;
                            if (!bytes || status !== Soup.Status.OK) {
                                if (!cancellable?.is_cancelled())
                                    console.warn(`[QuickSpot] HTTP ${status} for ${url}`);
                                resolve(null);
                                return;
                            }
                            const text = decodeUtf8(bytes.get_data());
                            resolve(JSON.parse(text));
                        } catch (e) {
                            if (!cancellable?.is_cancelled())
                                console.warn(`[QuickSpot] Network error for ${url}:`, e.message);
                            resolve(null);
                        }
                    },
                );
            } catch (e) {
                console.warn(`[QuickSpot] Failed to create request for ${url}:`, e.message);
                resolve(null);
            }
        });
    }

    async lookupDictOrTranslateAsync(rawQuery, cancellable) {
        const q = rawQuery.trim();
        if (!q)
            return [];

        const trMatch = q.match(/^(?:fy|tr|翻译)\s+(.+)$/i);
        if (trMatch) {
            const text = trMatch[1].trim();
            return this._translateAsync(text, cancellable);
        }

        const dictMatch = q.match(/^(?:dict|词典|查词)\s+(.+)$/i);
        if (dictMatch) {
            const word = dictMatch[1].trim();
            return this._lookupDictionaryAsync(word, cancellable);
        }

        return [];
    }

    async _lookupYoudaoSuggest(word, cancellable) {
        const url = `https://dict.youdao.com/suggest?num=5&ver=3.0&doctype=json&cache=false&le=en&q=${encodeURIComponent(word)}`;
        const data = await this._requestJson(url, cancellable);
        if (cancellable?.is_cancelled())
            return [];

        const entries = data?.data?.entries;
        if (!Array.isArray(entries) || entries.length === 0)
            return [];

        return entries
            .filter(e => e?.entry && e?.explain)
            .slice(0, 5)
            .map((e, idx) => ({
                id: `dict:yd:${idx}:${e.entry}`,
                group: _('Dictionary'),
                title: e.entry,
                subtitle: e.explain,
                iconName: 'accessories-dictionary-symbolic',
                badge: _('Youdao'),
                previewType: 'dict',
                previewMeta: {
                    word: e.entry,
                    phonetic: _('Youdao Dictionary'),
                    lines: e.explain.split(';').map(s => s.trim()).filter(Boolean),
                },
                activate: () => {
                    const copyText = `${e.entry}: ${e.explain}`;
                    this._copyText(copyText);
                    this._notify(_('QuickSpot Dictionary'), _('Copied definition for "%s"').replace('%s', e.entry));
                },
            }));
    }

    async _lookupEnglishDictApi(word, cancellable) {
        if (!/^[a-zA-Z-]+$/.test(word))
            return [];
        const data = await this._requestJson(
            `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`,
            cancellable,
        );
        if (!Array.isArray(data) || data.length === 0 || cancellable?.is_cancelled())
            return [];

        const entry = data[0];
        const phonetic = entry.phonetic || entry.phonetics?.find(p => p.text)?.text || '';
        const meanings = [];
        for (const m of (entry.meanings || []).slice(0, 3)) {
            const pos = m.partOfSpeech || '';
            for (const d of (m.definitions || []).slice(0, 2)) {
                if (d.definition)
                    meanings.push(`[${pos}] ${d.definition}`);
            }
        }
        if (meanings.length === 0)
            return [];

        return [{
            id: `dict:en:${word}`,
            group: _('Dictionary'),
            title: phonetic ? `${entry.word}  ${phonetic}` : entry.word,
            subtitle: meanings[0],
            iconName: 'accessories-dictionary-symbolic',
            badge: _('English Dict'),
            previewType: 'dict',
            previewMeta: {
                word: entry.word,
                phonetic,
                lines: meanings,
            },
            activate: () => {
                const copyText = `${entry.word} ${phonetic}\n${meanings.join('\n')}`.trim();
                this._copyText(copyText);
                this._notify(_('QuickSpot Dictionary'), _('Copied definition for "%s"').replace('%s', entry.word));
            },
        }];
    }

    async _lookupDictionaryAsync(word, cancellable) {
        const yd = await this._lookupYoudaoSuggest(word, cancellable);
        if (yd.length > 0 || cancellable?.is_cancelled())
            return yd;

        return this._lookupEnglishDictApi(word, cancellable);
    }

    _makeTranslateResult(text, translated, hasChinese, providerName) {
        return [{
            id: `tr:${providerName}:${text}`,
            group: _('Translation'),
            title: translated,
            subtitle: `${text}  ·  ${providerName} · ${_('Press Enter to copy')}`,
            iconName: 'preferences-desktop-locale-symbolic',
            badge: hasChinese ? 'ZH→EN' : 'EN→ZH',
            previewType: 'dict',
            previewMeta: {
                word: translated,
                phonetic: `${hasChinese ? 'Chinese → English' : 'English → Chinese'} (${providerName})`,
                lines: [
                    `${_('Source')}: ${text}`,
                    `${_('Translation')}: ${translated}`,
                ],
            },
            activate: () => {
                this._copyText(translated);
                this._notify(_('QuickSpot Translation'), _('Copied translation: %s').replace('%s', translated));
            },
        }];
    }

    async _translateGoogle(text, hasChinese, cancellable) {
        const tl = hasChinese ? 'en' : 'zh-CN';
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t&q=${encodeURIComponent(text)}`;
        const data = await this._requestJson(url, cancellable);
        if (!Array.isArray(data) || !Array.isArray(data[0]) || cancellable?.is_cancelled())
            return null;
        const translated = data[0].map(seg => (Array.isArray(seg) ? seg[0] : '')).join('').trim();
        return translated ? this._makeTranslateResult(text, translated, hasChinese, _('Google Translate')) : null;
    }

    async _translateMyMemory(text, hasChinese, cancellable) {
        const pair = hasChinese ? 'zh-CN|en' : 'en|zh-CN';
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
        const data = await this._requestJson(url, cancellable);
        if (!data || cancellable?.is_cancelled())
            return null;

        const status = Number(data.responseStatus ?? 200);
        if (status !== 200)
            return null;

        const translated = data.responseData?.translatedText?.trim();
        if (!translated || /^MYMEMORY WARNING/i.test(translated))
            return null;

        return this._makeTranslateResult(text, translated, hasChinese, 'MyMemory');
    }

    async _translateAsync(text, cancellable) {
        const hasChinese = /[\u4e00-\u9fff]/.test(text);
        const googleCancel = new Gio.Cancellable();
        const mmCancel = new Gio.Cancellable();

        let parentId = 0;
        if (cancellable) {
            if (cancellable.is_cancelled())
                return [];
            parentId = cancellable.connect(() => {
                googleCancel.cancel();
                mmCancel.cancel();
            });
        }

        let firstSuccess = null;
        try {
            firstSuccess = await new Promise(resolve => {
                let pending = 2;
                let resolved = false;
                const onDone = (res, loserCancel) => {
                    if (!resolved && res && res.length > 0) {
                        resolved = true;
                        loserCancel.cancel();
                        resolve(res);
                        return;
                    }
                    pending--;
                    if (!resolved && pending === 0)
                        resolve(null);
                };
                this._translateGoogle(text, hasChinese, googleCancel)
                    .then(res => onDone(res, mmCancel))
                    .catch(() => onDone(null, mmCancel));
                this._translateMyMemory(text, hasChinese, mmCancel)
                    .then(res => onDone(res, googleCancel))
                    .catch(() => onDone(null, googleCancel));
            });
        } finally {
            if (parentId && cancellable)
                cancellable.disconnect(parentId);
        }

        if (firstSuccess || cancellable?.is_cancelled())
            return firstSuccess || [];

        return this._lookupYoudaoSuggest(text, cancellable);
    }
}
