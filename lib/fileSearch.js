// Global async file search (fd / fdfind / localsearch), mtime-cached recent files, file reveal, and streaming preview metadata.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {loadContentsAsync, queryInfoAsync, readHeadBytesAsync} from './gioAsync.js';
import {_} from './i18n.js';

const MAX_RECENT_FILES = 5;
const MAX_RECENT_CANDIDATES = 180;
const MAX_RECENT_CACHED = 150;
const RECENT_STAT_BATCH = 30;
const MAX_GLOBAL_FILES = 8;
const PREVIEW_HEAD_BYTES = 1024;
const PREVIEW_MAX_CHARS = 600;

const EXCLUDED_DIRS = [
    '.git',
    'node_modules',
    '.cache',
    '.local/share/Trash',
    '.cargo',
    '.rustup',
    '.npm',
    '.venv',
    '__pycache__',
    '.mozilla',
    '.config/google-chrome',
    '.config/chromium',
];

let _cachedBackend = null;

function resolveSearchBackend() {
    if (_cachedBackend)
        return _cachedBackend;

    const fdBin = GLib.find_program_in_path('fd') || GLib.find_program_in_path('fdfind');
    if (fdBin) {
        _cachedBackend = {type: 'fd', bin: fdBin};
        return _cachedBackend;
    }

    const lsBin = GLib.find_program_in_path('localsearch');
    if (lsBin) {
        _cachedBackend = {type: 'localsearch', bin: lsBin};
        return _cachedBackend;
    }

    _cachedBackend = {type: 'none', bin: null};
    return _cachedBackend;
}

function decodeUtf8(bytes) {
    return new TextDecoder('utf-8', {fatal: false}).decode(bytes);
}

export function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 ** 2)
        return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 ** 3)
        return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function prettyPath(filePath) {
    const home = GLib.get_home_dir();
    if (filePath === home)
        return '~';
    if (filePath.startsWith(`${home}/`))
        return `~${filePath.slice(home.length)}`;
    return filePath;
}

export function revealFileInFolder(filePath) {
    const file = Gio.File.new_for_path(filePath);
    const uri = file.get_uri();

    try {
        Gio.DBus.session.call(
            'org.freedesktop.FileManager1',
            '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1',
            'ShowItems',
            new GLib.Variant('(ass)', [[uri], '']),
            null,
            Gio.DBusCallFlags.NONE,
            2000,
            null,
            (_conn, res) => {
                try {
                    Gio.DBus.session.call_finish(res);
                } catch {
                    const parent = file.get_parent();
                    if (parent) {
                        try {
                            Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
                        } catch {
                            // Ignore
                        }
                    }
                }
            },
        );
    } catch {
        const parent = file.get_parent();
        if (parent) {
            try {
                Gio.AppInfo.launch_default_for_uri(parent.get_uri(), null);
            } catch {
                // Ignore
            }
        }
    }
}

function isPreviewableTextMime(mime) {
    if (!mime)
        return false;
    return mime.startsWith('text/') ||
        mime === 'application/json' ||
        mime === 'application/xml' ||
        mime === 'application/javascript' ||
        mime === 'application/x-shellscript' ||
        mime === 'application/toml' ||
        mime === 'application/yaml' ||
        mime === 'application/x-yaml';
}

export async function getFilePreviewInfoAsync(filePath, cancellable = null) {
    const fallback = {
        isDir: false,
        size: '',
        mime: '',
        modified: '',
        snippet: '',
        pretty: prettyPath(filePath),
    };

    try {
        const file = Gio.File.new_for_path(filePath);
        const info = await queryInfoAsync(
            file,
            'standard::size,standard::content-type,standard::type,time::modified',
            cancellable,
        );
        if (!info || cancellable?.is_cancelled())
            return fallback;

        const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
        const byteSize = info.get_size();
        const size = isDir ? _('Folder') : formatFileSize(byteSize);
        const mime = info.get_content_type() || (isDir ? 'inode/directory' : 'unknown');
        const mtimeSec = info.get_attribute_uint64('time::modified');
        let modified = '';
        if (mtimeSec) {
            const dt = GLib.DateTime.new_from_unix_local(mtimeSec);
            if (dt)
                modified = dt.format('%Y-%m-%d %H:%M');
        }

        let snippet = '';
        if (!isDir && byteSize > 0 && isPreviewableTextMime(mime)) {
            const headBytes = await readHeadBytesAsync(file, PREVIEW_HEAD_BYTES, cancellable);
            if (headBytes && headBytes.length > 0 && !cancellable?.is_cancelled()) {
                let decoded = decodeUtf8(headBytes);
                if (headBytes.length >= PREVIEW_HEAD_BYTES)
                    decoded = decoded.replace(/\uFFFD+$/, '');
                decoded = decoded.replace(/\r/g, '');
                snippet = decoded.split('\n').slice(0, 10).join('\n').trim();
                if (snippet.length > PREVIEW_MAX_CHARS)
                    snippet = `${snippet.slice(0, PREVIEW_MAX_CHARS)}…`;
            }
        }

        return {isDir, size, mime, modified, snippet, pretty: prettyPath(filePath)};
    } catch {
        return fallback;
    }
}

function resolveFileIconName(basename, isDir) {
    if (isDir)
        return 'folder-symbolic';
    if (/\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(basename))
        return 'image-x-generic-symbolic';
    if (/\.(mp4|mkv|webm|avi|mov)$/i.test(basename))
        return 'video-x-generic-symbolic';
    if (/\.(mp3|flac|ogg|wav|m4a)$/i.test(basename))
        return 'audio-x-generic-symbolic';
    if (/\.(pdf|epub|docx?|odt|pptx?|xlsx?)$/i.test(basename))
        return 'x-office-document-symbolic';
    if (/\.(zip|tar|gz|xz|zst|7z|rar)$/i.test(basename))
        return 'package-x-generic-symbolic';
    return 'text-x-generic-symbolic';
}

function makeFileResult(filePath, badge, group, isDir = false) {
    const basename = GLib.path_get_basename(filePath);
    const dirname = prettyPath(GLib.path_get_dirname(filePath));
    const uri = Gio.File.new_for_path(filePath).get_uri();
    const iconName = resolveFileIconName(basename, isDir);

    return {
        id: `file:${filePath}`,
        group,
        title: basename,
        subtitle: dirname,
        iconName,
        badge,
        filePath,
        previewType: 'file',
        secondaryHint: _('Ctrl+Enter Reveal in folder'),
        activate: timestamp => {
            try {
                const ctx = typeof global !== 'undefined' && global.create_app_launch_context
                    ? global.create_app_launch_context(timestamp, -1)
                    : null;
                Gio.AppInfo.launch_default_for_uri(uri, ctx);
            } catch (e) {
                console.error(`[QuickSpot] Failed to open file ${filePath}:`, e);
            }
        },
        secondaryActivate: () => revealFileInFolder(filePath),
    };
}

export class RecentFilesCache {
    constructor(customPath = null) {
        this._path = customPath || GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
        this._entries = [];
        this._lastMtime = '';
        this._refreshPromise = null;
    }

    reset() {
        this._entries = [];
        this._lastMtime = '';
    }

    refreshAsync() {
        if (this._refreshPromise)
            return this._refreshPromise;

        this._refreshPromise = this._doRefreshAsync().finally(() => {
            this._refreshPromise = null;
        });
        return this._refreshPromise;
    }

    async _doRefreshAsync() {
        try {
            const file = Gio.File.new_for_path(this._path);
            const info = await queryInfoAsync(file, 'time::modified,time::modified-usec');
            if (!info) {
                const hadEntries = this._entries.length > 0;
                this._entries = [];
                this._lastMtime = '';
                return hadEntries;
            }

            const mtimeKey = `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;
            if (mtimeKey === this._lastMtime)
                return false;

            const bytes = await loadContentsAsync(file);
            if (!bytes)
                return false;

            const xml = decodeUtf8(bytes);
            const tagRegex = /<bookmark\b([^>]*)>/g;
            const candidates = [];
            const seenPaths = new Set();
            let tagMatch;

            while ((tagMatch = tagRegex.exec(xml)) !== null) {
                const attrs = tagMatch[1];
                const hrefMatch = attrs.match(/\bhref="(file:\/\/[^"]+)"/);
                if (!hrefMatch)
                    continue;
                const modMatch = attrs.match(/\bmodified="([^"]*)"/);
                const modified = modMatch ? modMatch[1] : '';

                try {
                    let filePath = decodeURIComponent(hrefMatch[1].slice('file://'.length));
                    if (filePath.length > 1 && filePath.endsWith('/'))
                        filePath = filePath.slice(0, -1);
                    if (!filePath || seenPaths.has(filePath))
                        continue;
                    seenPaths.add(filePath);
                    candidates.push({filePath, modified});
                } catch {
                    // Ignore malformed URIs
                }
            }

            candidates.sort((a, b) => b.modified.localeCompare(a.modified));
            const topCandidates = candidates.slice(0, MAX_RECENT_CANDIDATES);
            const verified = [];

            for (let i = 0; i < topCandidates.length && verified.length < MAX_RECENT_CACHED; i += RECENT_STAT_BATCH) {
                const batch = topCandidates.slice(i, i + RECENT_STAT_BATCH);
                const infos = await Promise.all(
                    batch.map(c => queryInfoAsync(Gio.File.new_for_path(c.filePath), 'standard::type')),
                );
                for (let j = 0; j < batch.length && verified.length < MAX_RECENT_CACHED; j++) {
                    const fInfo = infos[j];
                    if (!fInfo)
                        continue;
                    const {filePath, modified} = batch[j];
                    const basename = GLib.path_get_basename(filePath);
                    verified.push({
                        filePath,
                        lowerName: basename.toLowerCase(),
                        lowerPath: filePath.toLowerCase(),
                        modified,
                        isDir: fInfo.get_file_type() === Gio.FileType.DIRECTORY,
                    });
                }
            }

            this._entries = verified;
            this._lastMtime = mtimeKey;
            return true;
        } catch {
            return false;
        }
    }

    search(queryLower) {
        if (!queryLower || queryLower.length < 2 || this._entries.length === 0)
            return [];

        const results = [];
        for (const entry of this._entries) {
            if (entry.lowerName.includes(queryLower) || entry.lowerPath.includes(queryLower)) {
                results.push(makeFileResult(entry.filePath, _('Recent'), _('Recent Files'), entry.isDir));
                if (results.length >= MAX_RECENT_FILES)
                    break;
            }
        }
        return results;
    }
}

/**
 * Searches files under $HOME asynchronously using `fd`/`fdfind` (fast, non-blocking, cancellable),
 * falling back to `localsearch search` if unavailable. Zero main-thread synchronous stat().
 */
export function searchGlobalFilesAsync(query, cancellable, excludePaths = new Set(), customRoot = null) {
    return new Promise(resolve => {
        const trimmed = query.trim();
        if (trimmed.length < 2) {
            resolve([]);
            return;
        }

        const backend = resolveSearchBackend();
        if (backend.type === 'none') {
            resolve([]);
            return;
        }

        const searchRoot = customRoot || GLib.get_home_dir();
        const isLocalSearch = backend.type === 'localsearch';
        let argv;

        if (!isLocalSearch) {
            argv = [
                backend.bin,
                '--color=never',
                '--ignore-case',
                '--fixed-strings',
                '--max-depth', '6',
                '--max-results', String(MAX_GLOBAL_FILES + 4),
            ];
            for (const ex of EXCLUDED_DIRS)
                argv.push('--exclude', ex);
            argv.push(trimmed, searchRoot);
        } else {
            argv = [backend.bin, 'search', '--limit', String(MAX_GLOBAL_FILES), trimmed];
        }

        try {
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
            );

            let cancelId = 0;
            if (cancellable) {
                cancelId = cancellable.connect(() => {
                    try {
                        proc.force_exit();
                    } catch {
                        // Ignore
                    }
                });
            }

            proc.communicate_utf8_async(null, cancellable, async (p, res) => {
                if (cancelId && cancellable)
                    cancellable.disconnect(cancelId);

                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    if (!stdout || cancellable?.is_cancelled()) {
                        resolve([]);
                        return;
                    }

                    const lines = stdout.split('\n');
                    const parsedItems = [];

                    for (const line of lines) {
                        let filePath = line.trim();
                        if (!filePath)
                            continue;

                        if (isLocalSearch) {
                            const m = filePath.match(/file:\/\/\S+/);
                            if (!m)
                                continue;
                            try {
                                filePath = decodeURIComponent(m[0].slice('file://'.length));
                            } catch {
                                continue;
                            }
                        }

                        const hasTrailingSlash = filePath.length > 1 && filePath.endsWith('/');
                        if (hasTrailingSlash)
                            filePath = filePath.slice(0, -1);

                        if (excludePaths.has(filePath))
                            continue;
                        excludePaths.add(filePath);

                        parsedItems.push({filePath, isDir: hasTrailingSlash});
                        if (parsedItems.length >= MAX_GLOBAL_FILES)
                            break;
                    }

                    if (cancellable?.is_cancelled() || parsedItems.length === 0) {
                        resolve([]);
                        return;
                    }

                    if (isLocalSearch) {
                        const infos = await Promise.all(
                            parsedItems.map(it => queryInfoAsync(Gio.File.new_for_path(it.filePath), 'standard::type', cancellable)),
                        );
                        if (cancellable?.is_cancelled()) {
                            resolve([]);
                            return;
                        }
                        for (let i = 0; i < parsedItems.length; i++)
                            parsedItems[i].isDir = infos[i]?.get_file_type() === Gio.FileType.DIRECTORY;
                    }

                    resolve(parsedItems.map(it => makeFileResult(it.filePath, _('File'), _('Files'), it.isDir)));
                } catch {
                    resolve([]);
                }
            });
        } catch {
            resolve([]);
        }
    });
}
