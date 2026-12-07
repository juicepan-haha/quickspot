// Lightweight non-blocking persistent frecency (frequency + recency) tracker.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {loadContentsAsync, replaceContentsAsync} from './gioAsync.js';

const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_ENTRIES = 300;
const SAVE_DEBOUNCE_MS = 500;

export class FrecencyStore {
    constructor(customDir = null) {
        this._dir = customDir || GLib.build_filenamev([GLib.get_user_cache_dir(), 'quickspot']);
        this._path = GLib.build_filenamev([this._dir, 'frecency.json']);
        this._data = {};
        this._preLoadDelta = {};
        this._loaded = false;
        this._loadPromise = null;
        this._saveTimeoutId = 0;
        this._dirty = false;
        this._dirEnsured = false;
    }

    loadAsync() {
        if (this._loadPromise)
            return this._loadPromise;

        this._loadPromise = (async () => {
            try {
                const bytes = await loadContentsAsync(Gio.File.new_for_path(this._path));
                if (bytes) {
                    const text = new TextDecoder('utf-8').decode(bytes);
                    const parsed = JSON.parse(text);
                    if (parsed && typeof parsed === 'object') {
                        const merged = {...parsed};
                        for (const [id, delta] of Object.entries(this._preLoadDelta)) {
                            const prev = merged[id] || {count: 0, lastUsed: 0};
                            merged[id] = {
                                count: (prev.count || 0) + delta.count,
                                lastUsed: Math.max(prev.lastUsed || 0, delta.lastUsed),
                            };
                        }
                        this._data = merged;
                    }
                }
            } catch {
                // Keep in-memory state on corrupt or missing cache
            } finally {
                this._preLoadDelta = {};
                this._loaded = true;
            }
        })();

        return this._loadPromise;
    }

    _scheduleSave() {
        this._dirty = true;
        if (this._saveTimeoutId)
            return;

        this._saveTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, SAVE_DEBOUNCE_MS, () => {
            this._saveTimeoutId = 0;
            this.flushAsync();
            return GLib.SOURCE_REMOVE;
        });
    }

    async flushAsync() {
        if (this._saveTimeoutId) {
            GLib.source_remove(this._saveTimeoutId);
            this._saveTimeoutId = 0;
        }
        this._dirty = false;

        try {
            if (!this._dirEnsured) {
                GLib.mkdir_with_parents(this._dir, 0o755);
                this._dirEnsured = true;
            }
            const entries = Object.entries(this._data);
            if (entries.length > MAX_ENTRIES) {
                entries.sort((a, b) => (b[1].lastUsed || 0) - (a[1].lastUsed || 0));
                this._data = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
            }
            const file = Gio.File.new_for_path(this._path);
            await replaceContentsAsync(file, JSON.stringify(this._data));
        } catch {
            // Non-critical cache failure
        }
    }

    record(id) {
        if (!id)
            return;
        const now = Date.now();
        const prev = this._data[id] || {count: 0, lastUsed: 0};
        this._data[id] = {
            count: (prev.count || 0) + 1,
            lastUsed: now,
        };
        if (!this._loaded) {
            const dPrev = this._preLoadDelta[id] || {count: 0, lastUsed: 0};
            this._preLoadDelta[id] = {
                count: dPrev.count + 1,
                lastUsed: now,
            };
        }
        this._scheduleSave();
    }

    getCount(id) {
        return this._data[id]?.count || 0;
    }

    score(id) {
        const item = this._data[id];
        if (!item)
            return 0;
        const age = Math.max(0, Date.now() - (item.lastUsed || 0));
        const decay = Math.pow(0.5, age / HALF_LIFE_MS);
        return Math.min(40, Math.log2(item.count + 1) * 14 * (0.3 + 0.7 * decay));
    }

    destroy() {
        if (this._saveTimeoutId) {
            GLib.source_remove(this._saveTimeoutId);
            this._saveTimeoutId = 0;
        }
        if (this._dirty)
            this.flushAsync();
    }
}
