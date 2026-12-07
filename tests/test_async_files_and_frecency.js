import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {FrecencyStore} from '../lib/frecency.js';
import {getFilePreviewInfoAsync, RecentFilesCache, searchGlobalFilesAsync} from '../lib/fileSearch.js';

function assert(cond, msg) {
    if (!cond)
        throw new Error(`ASSERTION FAILED: ${msg}`);
}

const loop = GLib.MainLoop.new(null, false);
const tmpDir = GLib.Dir.make_tmp('quickspot-t2-XXXXXX');
let exitCode = 0;

(async () => {
    assert(!Object.prototype.hasOwnProperty.call(Gio.File.prototype, '_original_query_info_async'), 'must not patch Gio.File.prototype');

    // 1. Streaming 1024-byte preview + UTF-8 multi-byte cut safety
    const txtPath = GLib.build_filenamev([tmpDir, 'utf8-cut.txt']);
    const payload = `${'A'.repeat(341)}${'中'.repeat(300)}`;
    GLib.file_set_contents(txtPath, payload);

    const preview = await getFilePreviewInfoAsync(txtPath, null);
    assert(!preview.snippet.includes('\uFFFD'), 'snippet must not contain UTF-8 replacement char');
    assert(preview.snippet.endsWith('中'), 'snippet ends cleanly on valid Chinese character');
    assert(preview.size.includes('KB'), 'preview formats file size');

    // 2. RecentFilesCache mtime-gated async refresh + percent-encoded Chinese URI
    const cnFile = GLib.build_filenamev([tmpDir, '报告 2026.md']);
    const subDir = GLib.build_filenamev([tmpDir, '项目目录']);
    GLib.file_set_contents(cnFile, '# 报告');
    GLib.mkdir_with_parents(subDir, 0o755);

    const xbelPath = GLib.build_filenamev([tmpDir, 'recently-used.xbel']);
    const cnUri = Gio.File.new_for_path(cnFile).get_uri();
    const dirUri = Gio.File.new_for_path(subDir).get_uri();
    GLib.file_set_contents(xbelPath, `<?xml version="1.0"?>
<xbel>
  <bookmark href="${cnUri}" modified="2026-12-07T10:00:00Z"/>
  <bookmark href="${dirUri}" modified="2026-12-07T11:00:00Z"/>
</xbel>`);

    const recent = new RecentFilesCache(xbelPath);
    assert((await recent.refreshAsync()) === true, 'initial refresh loads entries');
    assert((await recent.refreshAsync()) === false, 'second refresh with unchanged mtime skips disk read');

    const hits = recent.search('报告');
    assert(hits.length === 1 && hits[0].title === '报告 2026.md', 'finds percent-decoded Chinese file');
    const dirHits = recent.search('项目目录');
    assert(dirHits.length === 1 && dirHits[0].iconName === 'folder-symbolic', 'directory icon detected without sync file_test');

    // 3. Global file search async directory detection
    const globalHits = await searchGlobalFilesAsync('项目目录', null, new Set(), tmpDir);
    assert(globalHits.length === 1 && globalHits[0].iconName === 'folder-symbolic', 'fd trailing slash marks directory icon without sync stat');

    // 4. FrecencyStore async load & debounced async flush
    const store1 = new FrecencyStore(tmpDir);
    store1.record('app:early.desktop');
    await store1.loadAsync();
    store1.record('app:firefox.desktop');
    await store1.flushAsync();
    store1.destroy();

    const store2 = new FrecencyStore(tmpDir);
    await store2.loadAsync();
    assert(store2.getCount('app:early.desktop') === 1, 'pre-load increments merged cleanly');
    assert(store2.getCount('app:firefox.desktop') === 1, 'frecency persisted asynchronously');
    store2.destroy();

    console.log('test_async_files_and_frecency PASSED');
})().catch(e => {
    console.error(e);
    exitCode = 1;
}).finally(() => loop.quit());

loop.run();
if (exitCode !== 0)
    System.exit(exitCode);
