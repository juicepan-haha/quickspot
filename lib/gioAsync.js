// Private Promise-based Gio.File async helpers.
// Deliberately does NOT patch global Gio prototypes, so GNOME Shell's shared JS context stays untouched.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function queryInfoAsync(file, attrs, cancellable = null) {
    return new Promise(resolve => {
        try {
            file.query_info_async(
                attrs,
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (f, res) => {
                    try {
                        resolve(f.query_info_finish(res));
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

export function loadContentsAsync(file, cancellable = null) {
    return new Promise(resolve => {
        try {
            file.load_contents_async(cancellable, (f, res) => {
                try {
                    const [ok, bytes] = f.load_contents_finish(res);
                    resolve(ok && bytes ? bytes : null);
                } catch {
                    resolve(null);
                }
            });
        } catch {
            resolve(null);
        }
    });
}

export function readHeadBytesAsync(file, maxBytes, cancellable = null) {
    return new Promise(resolve => {
        try {
            file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (f, openRes) => {
                let stream;
                try {
                    stream = f.read_finish(openRes);
                } catch {
                    resolve(null);
                    return;
                }

                stream.read_bytes_async(maxBytes, GLib.PRIORITY_DEFAULT, cancellable, (s, readRes) => {
                    let data = null;
                    try {
                        const gbytes = s.read_bytes_finish(readRes);
                        if (gbytes)
                            data = gbytes.get_data();
                    } catch {
                        data = null;
                    }
                    try {
                        s.close_async(GLib.PRIORITY_DEFAULT, null, (s2, closeRes) => {
                            try {
                                s2.close_finish(closeRes);
                            } catch {
                                // Ignore close error
                            }
                        });
                    } catch {
                        // Ignore close error
                    }
                    resolve(data);
                });
            });
        } catch {
            resolve(null);
        }
    });
}

export function replaceContentsAsync(file, text, cancellable = null) {
    return new Promise(resolve => {
        try {
            const encoded = new TextEncoder().encode(text);
            const gbytes = GLib.Bytes.new(encoded);
            file.replace_contents_bytes_async(
                gbytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                cancellable,
                (f, res) => {
                    try {
                        f.replace_contents_finish(res);
                        resolve(true);
                    } catch {
                        resolve(false);
                    }
                },
            );
        } catch {
            resolve(false);
        }
    });
}

export function enumerateChildrenAsync(dir, attrs, cancellable = null) {
    return new Promise(resolve => {
        try {
            dir.enumerate_children_async(
                attrs,
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (d, enumRes) => {
                    let iter;
                    try {
                        iter = d.enumerate_children_finish(enumRes);
                    } catch {
                        resolve([]);
                        return;
                    }

                    const collected = [];
                    const nextBatch = () => {
                        iter.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (it, nextRes) => {
                            let batch = [];
                            try {
                                batch = it.next_files_finish(nextRes) || [];
                            } catch {
                                batch = [];
                            }
                            if (batch.length > 0) {
                                collected.push(...batch);
                                nextBatch();
                            } else {
                                try {
                                    it.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                                } catch {
                                    // Ignore
                                }
                                resolve(collected);
                            }
                        });
                    };
                    nextBatch();
                },
            );
        } catch {
            resolve([]);
        }
    });
}
