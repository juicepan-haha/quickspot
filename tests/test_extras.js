import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {ClipboardStore, BookmarksCache, NetServices} from '../lib/extras.js';

function assert(cond, msg) {
    if (!cond)
        throw new Error(`ASSERTION FAILED: ${msg}`);
}

const loop = GLib.MainLoop.new(null, false);
const tmpDir = GLib.Dir.make_tmp('quickspot-t3-XXXXXX');
let exitCode = 0;

(async () => {
    let listener = null;
    const regPath = GLib.build_filenamev([tmpDir, 'registry.txt']);
    GLib.file_set_contents(regPath, JSON.stringify([{contents: 'external-item-1'}]));

    const cb = new ClipboardStore({
        indicatorCachePath: regPath,
        connectSelection: onCopy => {
            listener = onCopy;
            return () => {
                listener = null;
            };
        },
    });

    cb.setEnabled(true);
    assert(typeof listener === 'function', 'selection connected when enabled');
    listener('secret-token-123');
    assert((await cb.refreshExternalAsync()) === true, 'initial indicator cache load');
    assert((await cb.refreshExternalAsync()) === false, 'unchanged mtime skips indicator cache reload');
    assert(cb.search('', true).length === 2, 'merges memory + external cache');

    cb.setEnabled(false);
    assert(listener === null, 'selection disconnected immediately when disabled');
    assert(cb.search('', true).length === 0, 'memory and external items purged when disabled');

    const browserRoot = GLib.build_filenamev([tmpDir, 'chromium']);
    const prof1 = GLib.build_filenamev([browserRoot, 'Profile 1']);
    GLib.mkdir_with_parents(prof1, 0o755);
    GLib.file_set_contents(
        GLib.build_filenamev([prof1, 'Bookmarks']),
        JSON.stringify({roots: {bookmark_bar: {children: [{type: 'url', name: 'GNOME 文档', url: 'https://gjs.guide'}]}}}),
    );

    const bm = new BookmarksCache([['Chromium', browserRoot]]);
    assert((await bm.refreshAsync()) === true, 'initial bookmarks loaded');
    assert((await bm.refreshAsync()) === false, 'unchanged mtime skipped');
    assert(bm.search('wendang').length === 1, 'pinyin matches multi-profile bookmark');

    const net = new NetServices(null, {
        fetchJson: url => new Promise(resolve => {
            if (url.includes('open.er-api.com')) {
                resolve({rates: {USD: 1, CNY: 7.12}});
                return;
            }
            if (url.includes('mymemory')) {
                resolve({
                    responseStatus: 429,
                    responseData: {translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS'},
                });
                return;
            }
            if (url.includes('googleapis')) {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                    resolve([[['你好世界', 'hello world']]]);
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            resolve(null);
        }),
    });

    const trRes = await net.lookupDictOrTranslateAsync('fy hello world', new Gio.Cancellable());
    assert(trRes.length === 1 && trRes[0].title === '你好世界', 'ignores MyMemory 429 warning and resolves Google');

    let myMemoryCancelled = false;
    const netRace = new NetServices(null, {
        fetchJson: (url, cancellable) => new Promise(resolve => {
            if (url.includes('googleapis')) {
                resolve([[['快速译文', 'fast']]]);
                return;
            }
            cancellable?.connect(() => {
                myMemoryCancelled = true;
                resolve(null);
            });
        }),
    });
    const fastRes = await netRace.lookupDictOrTranslateAsync('fy fast', new Gio.Cancellable());
    assert(fastRes[0].title === '快速译文' && myMemoryCancelled === true, 'winning provider cancels slow losing request');

    let fxNotified = false;
    net.prefetchFxRates(() => {
        fxNotified = true;
    });
    await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25, () => {
        r();
        return GLib.SOURCE_REMOVE;
    }));
    assert(fxNotified && net.getCachedFxRates()?.CNY === 7.12, 'prefetchFxRates invokes onUpdated callback');

    net.destroy();
    netRace.destroy();
    console.log('test_extras PASSED');
})().catch(e => {
    console.error(e);
    exitCode = 1;
}).finally(() => loop.quit());

loop.run();
if (exitCode !== 0)
    System.exit(exitCode);
