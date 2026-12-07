import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AnimationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DBusSearchManager} from './dbusProviders.js';
import {BookmarksCache, ClipboardStore, NetServices} from './extras.js';
import {getFilePreviewInfoAsync, RecentFilesCache, searchGlobalFilesAsync} from './fileSearch.js';
import {FrecencyStore} from './frecency.js';
import {_} from './i18n.js';
import {searchSync} from './providers.js';
import {canOpenFromActionMode, classifyShortcutKey, computePanelDimensions} from './searchUtils.js';

const LOCAL_ASYNC_DELAY_MS = 90;
const NETWORK_DELAY_MS = 260;

const DICT_QUERY_RE = /^(?:dict|词典|查词|fy|tr|翻译)\s+\S/i;
const CLIP_QUERY_RE = /^(?:cb|clip|剪贴板)(?:\s|$)/i;

const KEY_CONSTANTS = {
    CONTROL_MASK: Clutter.ModifierType.CONTROL_MASK,
    SHIFT_MASK: Clutter.ModifierType.SHIFT_MASK,
    MOD1_MASK: Clutter.ModifierType.MOD1_MASK,
    SUPER_MASK: Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK,
    KEY_Escape: Clutter.KEY_Escape,
    KEY_Down: Clutter.KEY_Down,
    KEY_Up: Clutter.KEY_Up,
    KEY_Tab: Clutter.KEY_Tab,
    KEY_ISO_Left_Tab: Clutter.KEY_ISO_Left_Tab,
    KEY_Return: Clutter.KEY_Return,
    KEY_KP_Enter: Clutter.KEY_KP_Enter,
    KEY_n: Clutter.KEY_n,
    KEY_p: Clutter.KEY_p,
    DIGITS: [
        Clutter.KEY_1, Clutter.KEY_2, Clutter.KEY_3,
        Clutter.KEY_4, Clutter.KEY_5, Clutter.KEY_6,
        Clutter.KEY_7, Clutter.KEY_8, Clutter.KEY_9,
    ],
    KP_DIGITS: [
        Clutter.KEY_KP_1, Clutter.KEY_KP_2, Clutter.KEY_KP_3,
        Clutter.KEY_KP_4, Clutter.KEY_KP_5, Clutter.KEY_KP_6,
        Clutter.KEY_KP_7, Clutter.KEY_KP_8, Clutter.KEY_KP_9,
    ],
};

const APPEARANCE_KEYS = new Set(['theme', 'font-size', 'show-preview', 'panel-width']);

function copyToClipboard(text) {
    St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}

function connectClipboardSelection(onCopy) {
    const selection = global.display.get_selection();
    const id = selection.connect('owner-changed', (_sel, selectionType) => {
        if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
            return;
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => onCopy(text));
    });
    return () => selection.disconnect(id);
}

export class QuickSpotPopup {
    constructor(settings) {
        this._settings = settings;
        this._ifaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        try {
            this._lockdownSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        } catch {
            this._lockdownSettings = null;
        }

        this._isOpen = false;
        this._grab = null;
        this._results = [];
        this._itemWidgets = [];
        this._selectedIndex = 0;

        this._syncItems = [];
        this._asyncItems = [];

        this._localTimeoutId = 0;
        this._netTimeoutId = 0;
        this._searchGen = 0;
        this._cancellable = null;
        this._previewCancellable = null;
        this._lastPreviewKey = null;

        this._frecency = new FrecencyStore();
        this._frecency.loadAsync();
        this._recentFiles = new RecentFilesCache();
        this._bookmarks = new BookmarksCache();
        this._clipboard = new ClipboardStore({
            copyText: copyToClipboard,
            notify: (title, body) => Main.notify(title, body),
            connectSelection: connectClipboardSelection,
        });
        this._clipboard.setEnabled(this._settings.get_boolean('enable-clipboard'));
        this._dbusSearch = new DBusSearchManager();
        this._net = new NetServices(this._settings, {
            copyText: copyToClipboard,
            notify: (title, body) => Main.notify(title, body),
        });

        this._buildUi();
        this._applyAppearance();

        this._settingsChangedId = this._settings.connect('changed', (_s, key) => {
            if (key === 'proxy-url')
                this._net.rebuildSession();
            else if (key === 'enable-clipboard')
                this._clipboard.setEnabled(this._settings.get_boolean('enable-clipboard'));
            else if (APPEARANCE_KEYS.has(key))
                this._applyAppearance();
        });
        this._ifaceChangedId = this._ifaceSettings.connect('changed::color-scheme', () => this._applyAppearance());
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUi() {
        this._overlay = new St.Widget({
            style_class: 'quickspot-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
        });

        this._overlay.connect('button-press-event', (_actor, event) => {
            const [clickX, clickY] = event.get_coords();
            const [panelX, panelY] = this._panel.get_transformed_position();
            const [panelW, panelH] = this._panel.get_transformed_size();
            const insidePanel =
                clickX >= panelX && clickX <= panelX + panelW &&
                clickY >= panelY && clickY <= panelY + panelH;
            if (!insidePanel) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        // Single bubble-phase keyboard handler so Clutter.Text / IME filters composition keys first
        this._overlay.connect('key-press-event', (_actor, event) => this._onKeyPress(event));

        this._panel = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'quickspot-panel',
            reactive: true,
        });
        this._overlay.add_child(this._panel);

        // Input row
        const inputBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'quickspot-input-box',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        inputBox.add_child(new St.Icon({
            icon_name: 'system-search-symbolic',
            style_class: 'quickspot-search-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        this._entry = new St.Entry({
            style_class: 'quickspot-entry',
            hint_text: _('Search apps, files, windows, or calculate…'),
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        inputBox.add_child(this._entry);
        this._panel.add_child(inputBox);

        this._divider = new St.Widget({
            style_class: 'quickspot-divider',
            x_expand: true,
            visible: false,
        });
        this._panel.add_child(this._divider);

        // Two-column body (left: grouped list, right: scrollable preview pane)
        this._bodyBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'quickspot-body',
            x_expand: true,
            visible: false,
        });

        this._resultsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'quickspot-results-list',
            x_expand: true,
        });

        this._scrollView = new St.ScrollView({
            style_class: 'quickspot-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
        });
        this._scrollView.add_child(this._resultsBox);
        this._bodyBox.add_child(this._scrollView);

        this._vDivider = new St.Widget({
            style_class: 'quickspot-vdivider',
            y_expand: true,
        });
        this._bodyBox.add_child(this._vDivider);

        this._previewPane = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'quickspot-preview',
            x_expand: true,
        });
        this._previewScroll = new St.ScrollView({
            style_class: 'quickspot-preview-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            y_expand: true,
        });
        this._previewScroll.add_child(this._previewPane);
        this._bodyBox.add_child(this._previewScroll);
        this._panel.add_child(this._bodyBox);

        // Footer hints
        this._footer = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'quickspot-footer',
            x_expand: true,
            visible: false,
        });
        this._footerLeft = new St.Label({
            text: _('↑↓ Select · Enter Open · Ctrl+1~9 Jump · cb Clipboard · tr Translate · dict Dictionary · > Command'),
            style_class: 'quickspot-footer-hint',
            x_expand: true,
        });
        this._footerLeft.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._footer.add_child(this._footerLeft);

        this._footerRight = new St.Label({
            text: '',
            style_class: 'quickspot-footer-action',
        });
        this._footer.add_child(this._footerRight);
        this._panel.add_child(this._footer);

        // Disable ClutterText's built-in activate so Return passes through IME first and bubbles cleanly
        this._entry.clutter_text.activatable = false;
        this._entry.clutter_text.connect('text-changed', () => this._onTextChanged());
    }

    _shouldUseLightTheme() {
        const pref = this._settings.get_string('theme');
        if (pref === 'light')
            return true;
        if (pref === 'dark')
            return false;
        const scheme = this._ifaceSettings.get_string('color-scheme');
        return scheme === 'prefer-light' || scheme === 'default';
    }

    _applyAppearance() {
        if (!this._panel)
            return;

        if (this._shouldUseLightTheme())
            this._panel.add_style_class_name('quickspot-light');
        else
            this._panel.remove_style_class_name('quickspot-light');

        const fontSize = this._settings.get_string('font-size');
        this._panel.remove_style_class_name('quickspot-font-small');
        this._panel.remove_style_class_name('quickspot-font-large');
        if (fontSize === 'small')
            this._panel.add_style_class_name('quickspot-font-small');
        else if (fontSize === 'large')
            this._panel.add_style_class_name('quickspot-font-large');

        const showPreview = this._settings.get_boolean('show-preview');
        this._vDivider.visible = showPreview;
        this._previewScroll.visible = showPreview;
        if (!showPreview) {
            this._cancelPreview();
            this._previewPane.destroy_all_children();
            this._lastPreviewKey = null;
        }

        if (this._isOpen && this._monitor) {
            this._layoutPanel(this._monitor);
            if (showPreview && this._results.length > 0)
                this._renderPreview(this._results[this._selectedIndex]);
        }
    }

    _layoutPanel(monitor) {
        const showPreview = this._settings.get_boolean('show-preview');
        const {panelWidth, previewWidth, maxBodyHeight} = computePanelDimensions(
            this._settings.get_int('panel-width'),
            showPreview,
            monitor.width,
            monitor.height,
        );

        this._panel.set_width(panelWidth);
        this._panel.set_position(
            Math.floor((monitor.width - panelWidth) / 2),
            Math.floor(monitor.height * 0.17),
        );

        const heightStyle = `max-height: ${maxBodyHeight}px;`;
        this._bodyBox.style = heightStyle;
        this._scrollView.style = heightStyle;
        this._previewScroll.style = heightStyle;
        if (showPreview)
            this._previewScroll.set_width(previewWidth);
    }

    _getTargetMonitor() {
        const [px, py] = global.get_pointer();
        for (const monitor of Main.layoutManager.monitors) {
            if (px >= monitor.x && px < monitor.x + monitor.width &&
                py >= monitor.y && py < monitor.y + monitor.height)
                return monitor;
        }
        return Main.layoutManager.primaryMonitor;
    }

    toggle() {
        const allowedOpen = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
        if (!canOpenFromActionMode(this._isOpen, Main.actionMode, allowedOpen))
            return;

        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (this._isOpen)
            return;

        const monitor = this._getTargetMonitor();
        if (!monitor)
            return;
        this._monitor = monitor;

        this._applyAppearance();
        this._entry.set_text('');

        this._overlay.set_position(monitor.x, monitor.y);
        this._overlay.set_size(monitor.width, monitor.height);
        this._layoutPanel(monitor);

        Main.uiGroup.add_child(this._overlay);
        this._overlay.show();

        const grab = Main.pushModal(this._overlay, {
            actionMode: Shell.ActionMode.SYSTEM_MODAL,
        });
        if (!grab) {
            this._overlay.hide();
            Main.uiGroup.remove_child(this._overlay);
            return;
        }

        this._grab = grab;
        this._isOpen = true;

        this._onTextChanged();
        this._entry.clutter_text.grab_key_focus();
        this._refreshCachesInBackground();

        const stSettings = St.Settings.get();
        if (!stSettings || stSettings.enable_animations) {
            this._panel.remove_transition('opacity');
            this._panel.opacity = 0;
            this._panel.ease({
                opacity: 255,
                duration: 110,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._panel.opacity = 255;
        }
    }

    _refreshCachesInBackground() {
        const tasks = [this._recentFiles.refreshAsync()];
        if (this._settings.get_boolean('enable-bookmarks'))
            tasks.push(this._bookmarks.refreshAsync());
        if (this._settings.get_boolean('enable-clipboard'))
            tasks.push(this._clipboard.refreshExternalAsync());

        Promise.all(tasks).then(changes => {
            if (!this._isOpen || !changes.some(Boolean))
                return;
            if (this._entry.get_text().trim())
                this._refreshSyncInPlace();
        }).catch(() => {});
    }

    close() {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._cancelPendingSearch();
        this._cancelPreview();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._panel.remove_transition('opacity');
        this._overlay.hide();
        if (this._overlay.get_parent())
            this._overlay.get_parent().remove_child(this._overlay);

        this._clearResults();
    }

    _clearTimers() {
        if (this._localTimeoutId) {
            GLib.source_remove(this._localTimeoutId);
            this._localTimeoutId = 0;
        }
        if (this._netTimeoutId) {
            GLib.source_remove(this._netTimeoutId);
            this._netTimeoutId = 0;
        }
    }

    _cancelPendingSearch() {
        this._clearTimers();
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        this._searchGen++;
    }

    _cancelPreview() {
        if (this._previewCancellable) {
            this._previewCancellable.cancel();
            this._previewCancellable = null;
        }
    }

    _makeContext() {
        return {
            settings: this._settings,
            lockdownSettings: this._lockdownSettings,
            frecency: this._frecency,
            recentFiles: this._recentFiles,
            clipboard: this._clipboard,
            bookmarks: this._bookmarks,
            net: this._net,
            onFxUpdated: () => {
                if (this._isOpen)
                    this._refreshSyncInPlace();
            },
        };
    }

    _onTextChanged() {
        if (!this._isOpen)
            return;

        this._cancelPendingSearch();
        const gen = this._searchGen;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;

        const rawQuery = this._entry.get_text();
        this._syncItems = searchSync(rawQuery, this._makeContext());
        this._asyncItems = [];
        this._composeAndRender(false);

        const query = rawQuery.trim();
        if (!query || query.startsWith('>') || query.startsWith('?') || CLIP_QUERY_RE.test(query))
            return;

        if (DICT_QUERY_RE.test(query)) {
            if (!this._settings.get_boolean('enable-dictionary'))
                return;
            this._netTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, NETWORK_DELAY_MS, () => {
                this._netTimeoutId = 0;
                this._runDictLookup(query, gen, cancellable);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        if (query.length < 2)
            return;

        const wantFiles = this._settings.get_boolean('enable-global-files');
        const wantDbus = this._settings.get_boolean('enable-dbus-providers');
        if (!wantFiles && !wantDbus)
            return;

        this._localTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOCAL_ASYNC_DELAY_MS, () => {
            this._localTimeoutId = 0;
            this._runLocalAsync(query, gen, cancellable, wantFiles, wantDbus);
            return GLib.SOURCE_REMOVE;
        });
    }

    _isStale(gen, cancellable) {
        return gen !== this._searchGen || !this._isOpen || cancellable.is_cancelled();
    }

    _runLocalAsync(query, gen, cancellable, wantFiles, wantDbus) {
        if (wantFiles) {
            const seenFilePaths = new Set(this._syncItems.filter(i => i.filePath).map(i => i.filePath));
            searchGlobalFilesAsync(query, cancellable, seenFilePaths).then(items => {
                if (!this._isStale(gen, cancellable) && items.length > 0)
                    this._appendAsyncItems(items);
            }).catch(() => {});
        }

        if (wantDbus) {
            this._dbusSearch.searchAsync(query, cancellable).then(items => {
                if (!this._isStale(gen, cancellable) && items.length > 0)
                    this._appendAsyncItems(items);
            }).catch(() => {});
        }
    }

    _runDictLookup(query, gen, cancellable) {
        this._net.lookupDictOrTranslateAsync(query, cancellable).then(dictItems => {
            if (this._isStale(gen, cancellable))
                return;
            this._syncItems = dictItems.length > 0 ? dictItems : [{
                id: 'dict:empty',
                group: _('Dictionary & Translation'),
                title: _('No results found (or network unavailable)'),
                subtitle: query,
                iconName: 'dialog-information-symbolic',
                badge: _('Info'),
                previewType: 'generic',
                previewMeta: {
                    source: _('Dictionary & Translation'),
                    detail: _('No results found for "%s"').replace('%s', query),
                },
                activate: () => {},
            }];
            this._asyncItems = [];
            this._composeAndRender(false);
        }).catch(() => {});
    }

    _appendAsyncItems(newItems) {
        const existingIds = new Set([...this._syncItems, ...this._asyncItems].map(i => i.id));
        const fresh = newItems.filter(i => !existingIds.has(i.id));
        if (fresh.length === 0)
            return;
        this._asyncItems.push(...fresh);
        this._composeAndRender(true);
    }

    _refreshSyncInPlace() {
        const query = this._entry.get_text().trim();
        if (DICT_QUERY_RE.test(query))
            return;
        this._syncItems = searchSync(this._entry.get_text(), this._makeContext());
        const syncIds = new Set(this._syncItems.map(i => i.id));
        this._asyncItems = this._asyncItems.filter(i => !syncIds.has(i.id));
        this._composeAndRender(true);
    }

    _composeAndRender(preserveSelection) {
        const syncOnlyWebFallback = this._syncItems.length === 1 && this._syncItems[0].id?.startsWith('web:');
        const combined = syncOnlyWebFallback && this._asyncItems.length > 0
            ? [...this._asyncItems, ...this._syncItems]
            : [...this._syncItems, ...this._asyncItems];

        const prevSelectedId = preserveSelection ? this._results[this._selectedIndex]?.id : null;
        this._renderResults(combined, prevSelectedId);
    }

    _clearResults() {
        this._results = [];
        this._itemWidgets = [];
        this._syncItems = [];
        this._asyncItems = [];
        this._selectedIndex = 0;
        this._lastPreviewKey = null;
        this._resultsBox.destroy_all_children();
        this._previewPane.destroy_all_children();
        this._divider.hide();
        this._bodyBox.hide();
        this._footer.hide();
    }

    _buildIcon(item, size) {
        let iconActor = null;
        if (item.createIcon) {
            try {
                iconActor = item.createIcon(size);
            } catch {
                iconActor = null;
            }
        }
        if (!iconActor) {
            iconActor = new St.Icon({
                icon_name: item.iconName || 'application-x-executable-symbolic',
                icon_size: size,
                style_class: size > 32 ? 'quickspot-preview-icon' : 'quickspot-item-icon',
            });
        }
        iconActor.set_size(size, size);
        return iconActor;
    }

    _renderResults(items, prevSelectedId = null) {
        this._resultsBox.destroy_all_children();
        this._results = [];
        this._itemWidgets = [];

        if (items.length === 0) {
            this._cancelPreview();
            this._previewPane.destroy_all_children();
            this._lastPreviewKey = null;
            this._divider.hide();
            this._bodyBox.hide();
            this._footer.hide();
            return;
        }

        const groups = new Map();
        for (const item of items) {
            const g = item.group || _('Results');
            if (!groups.has(g))
                groups.set(g, []);
            groups.get(g).push(item);
        }

        let flatIndex = 0;
        for (const [groupName, groupItems] of groups.entries()) {
            this._resultsBox.add_child(new St.Label({
                text: groupName,
                style_class: 'quickspot-group-header',
                x_expand: true,
            }));

            for (const item of groupItems) {
                const idx = flatIndex++;
                this._results.push(item);

                const row = new St.BoxLayout({
                    orientation: Clutter.Orientation.HORIZONTAL,
                    style_class: 'quickspot-item',
                    reactive: true,
                    track_hover: true,
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });

                const iconActor = this._buildIcon(item, 32);
                iconActor.y_align = Clutter.ActorAlign.CENTER;
                row.add_child(iconActor);

                const textBox = new St.BoxLayout({
                    orientation: Clutter.Orientation.VERTICAL,
                    style_class: 'quickspot-item-text-box',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });

                const titleLabel = new St.Label({
                    text: item.title,
                    style_class: 'quickspot-item-title',
                    x_expand: true,
                });
                titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                textBox.add_child(titleLabel);

                if (item.subtitle) {
                    const subtitleLabel = new St.Label({
                        text: item.subtitle,
                        style_class: 'quickspot-item-subtitle',
                        x_expand: true,
                    });
                    subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    textBox.add_child(subtitleLabel);
                }
                row.add_child(textBox);

                if (item.badge) {
                    row.add_child(new St.Label({
                        text: item.badge,
                        style_class: 'quickspot-item-badge',
                        y_align: Clutter.ActorAlign.CENTER,
                    }));
                }
                if (idx < 9) {
                    row.add_child(new St.Label({
                        text: `^${idx + 1}`,
                        style_class: 'quickspot-item-index',
                        y_align: Clutter.ActorAlign.CENTER,
                    }));
                }

                row.connect('button-press-event', (_actor, event) => {
                    if (event.get_button() !== Clutter.BUTTON_PRIMARY)
                        return Clutter.EVENT_PROPAGATE;
                    this._selectedIndex = idx;
                    const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
                    this._activateSelected(ctrl);
                    return Clutter.EVENT_STOP;
                });

                this._resultsBox.add_child(row);
                this._itemWidgets.push(row);
            }
        }

        if (prevSelectedId) {
            const foundIdx = this._results.findIndex(r => r.id === prevSelectedId);
            this._selectedIndex = foundIdx >= 0 ? foundIdx : 0;
        } else {
            this._selectedIndex = 0;
        }

        this._divider.show();
        this._bodyBox.show();
        this._footer.show();
        this._updateSelection();
    }

    _updateSelection() {
        this._itemWidgets.forEach((widget, idx) => {
            if (idx === this._selectedIndex)
                widget.add_style_class_name('quickspot-item-selected');
            else
                widget.remove_style_class_name('quickspot-item-selected');
        });

        const selectedWidget = this._itemWidgets[this._selectedIndex];
        if (selectedWidget) {
            try {
                AnimationUtils.ensureActorVisibleInScrollView(this._scrollView, selectedWidget);
            } catch {
                // Ignore before layout
            }
        }

        const item = this._results[this._selectedIndex];
        this._footerRight.text = item?.secondaryHint || '';

        if (this._settings.get_boolean('show-preview'))
            this._renderPreview(item);
    }

    _previewKeyFor(item) {
        if (!item)
            return null;
        const metaKey = item.previewMeta ? JSON.stringify(item.previewMeta) : '';
        return `${item.id}\u0000${item.title}\u0000${item.subtitle || ''}\u0000${metaKey}\u0000${item.previewText || ''}`;
    }

    _addPreviewLabel(text, styleClass, {center = false, wrap = false, wordChar = false, expand = false} = {}) {
        const lbl = new St.Label({
            text: text ?? '',
            style_class: styleClass,
            x_expand: expand,
        });
        if (center)
            lbl.x_align = Clutter.ActorAlign.CENTER;
        if (wrap) {
            lbl.clutter_text.line_wrap = true;
            if (wordChar)
                lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        }
        this._previewPane.add_child(lbl);
        return lbl;
    }

    _addMetaRow(labelText, valueText) {
        if (!valueText)
            return;
        const row = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'quickspot-preview-row',
            x_expand: true,
        });
        row.add_child(new St.Label({
            text: labelText,
            style_class: 'quickspot-preview-key',
        }));
        const val = new St.Label({
            text: valueText,
            style_class: 'quickspot-preview-val',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        val.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        row.add_child(val);
        this._previewPane.add_child(row);
    }

    _renderPreview(item) {
        const key = this._previewKeyFor(item);
        if (key !== null && key === this._lastPreviewKey)
            return;
        this._lastPreviewKey = key;

        this._cancelPreview();
        this._previewPane.destroy_all_children();
        if (this._previewScroll?.vadjustment)
            this._previewScroll.vadjustment.value = 0;
        if (!item)
            return;

        if (item.previewType === 'math' && item.previewMeta) {
            this._addPreviewLabel(item.previewMeta.category || _('Calculation'), 'quickspot-preview-tag', {center: true});
            this._addPreviewLabel(item.previewMeta.result, 'quickspot-preview-math-result', {center: true, wrap: true});
            this._addPreviewLabel(item.previewMeta.expression, 'quickspot-preview-subtitle', {center: true, wrap: true});
            return;
        }

        if (item.previewType === 'clipboard') {
            this._addPreviewLabel(_('Clipboard Preview'), 'quickspot-preview-tag');
            const raw = item.previewText || '';
            const clipped = raw.length > 1500 ? `${raw.slice(0, 1500)}…` : raw;
            this._addPreviewLabel(clipped, 'quickspot-preview-code', {wrap: true, wordChar: true, expand: true});
            this._addMetaRow(_('Characters'), `${raw.length}`);
            return;
        }

        if (item.previewType === 'dict' && item.previewMeta) {
            this._addPreviewLabel(item.previewMeta.word, 'quickspot-preview-title', {wrap: true, wordChar: true});
            if (item.previewMeta.phonetic)
                this._addPreviewLabel(item.previewMeta.phonetic, 'quickspot-preview-tag');
            for (const line of item.previewMeta.lines || [])
                this._addPreviewLabel(line, 'quickspot-preview-body', {wrap: true, wordChar: true, expand: true});
            return;
        }

        const bigIcon = this._buildIcon(item, 64);
        bigIcon.x_align = Clutter.ActorAlign.CENTER;
        this._previewPane.add_child(bigIcon);

        this._addPreviewLabel(item.title, 'quickspot-preview-title', {center: true, wrap: true, wordChar: true});

        if (item.previewType === 'app' && item.previewMeta) {
            this._addPreviewLabel(item.previewMeta.description, 'quickspot-preview-subtitle', {center: true, wrap: true});
            this._addMetaRow(_('Type'), _('Application'));
            this._addMetaRow(_('Command'), item.previewMeta.exec);
            if (item.previewMeta.count > 0)
                this._addMetaRow(_('Launched'), _('%d times').replace('%d', String(item.previewMeta.count)));
        } else if (item.previewType === 'file' && item.filePath) {
            this._renderFilePreviewAsync(item);
        } else if (item.previewType === 'window' && item.previewMeta) {
            this._addMetaRow(_('App'), item.previewMeta.appName || _('Window'));
            this._addMetaRow(_('Workspace'), _('Workspace %d').replace('%d', String(item.previewMeta.workspace)));
        } else if (item.previewType === 'bookmark' && item.previewMeta) {
            this._addMetaRow(_('Source'), item.previewMeta.browser);
            this._addPreviewLabel(item.previewMeta.url, 'quickspot-preview-code', {wrap: true, wordChar: true, expand: true});
        } else {
            const detail = item.previewMeta?.detail || item.subtitle || '';
            if (detail)
                this._addPreviewLabel(detail, 'quickspot-preview-subtitle', {center: true, wrap: true});
            if (item.previewMeta?.source)
                this._addMetaRow(_('Source'), item.previewMeta.source);
        }
    }

    _renderFilePreviewAsync(item) {
        this._addMetaRow(_('Path'), item.subtitle ? `${item.subtitle}/${item.title}` : item.filePath);

        const cancellable = new Gio.Cancellable();
        this._previewCancellable = cancellable;
        const expectedKey = this._lastPreviewKey;

        getFilePreviewInfoAsync(item.filePath, cancellable).then(info => {
            if (cancellable.is_cancelled() || !this._isOpen || this._lastPreviewKey !== expectedKey)
                return;
            if (this._previewCancellable === cancellable)
                this._previewCancellable = null;

            this._addMetaRow(_('Size'), info.size);
            this._addMetaRow(_('Modified'), info.modified);
            this._addMetaRow(_('Type'), info.mime);
            if (info.snippet)
                this._addPreviewLabel(info.snippet, 'quickspot-preview-code', {wrap: true, wordChar: true, expand: true});
        }).catch(() => {});
    }

    _moveSelection(delta) {
        if (this._results.length === 0)
            return;
        const count = this._results.length;
        this._selectedIndex = (this._selectedIndex + delta + count) % count;
        this._updateSelection();
    }

    _activateSelected(secondary = false) {
        if (!this._isOpen)
            return;

        this._clearTimers();

        const item = this._results[this._selectedIndex];
        if (!item) {
            this.close();
            return;
        }

        const timestamp = global.get_current_time() || global.display.get_current_time_roundtrip();
        const action = (secondary && item.secondaryActivate)
            ? item.secondaryActivate
            : item.activate;

        this.close();

        try {
            action(timestamp);
        } catch (e) {
            console.error('[QuickSpot] Activation failed:', e);
        }
    }

    _onKeyPress(event) {
        if (this._entry?.clutter_text?.has_preedit() || Main.inputMethod?.hasPreedit?.())
            return Clutter.EVENT_PROPAGATE;

        const result = classifyShortcutKey(event.get_key_symbol(), event.get_state(), KEY_CONSTANTS);

        switch (result.action) {
        case 'close':
            this.close();
            return Clutter.EVENT_STOP;
        case 'digit':
            if (result.digitIndex < this._results.length) {
                this._selectedIndex = result.digitIndex;
                this._activateSelected(false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        case 'move_down':
            this._moveSelection(1);
            return Clutter.EVENT_STOP;
        case 'move_up':
            this._moveSelection(-1);
            return Clutter.EVENT_STOP;
        case 'activate':
            this._activateSelected(result.secondary);
            return Clutter.EVENT_STOP;
        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    destroy() {
        this.close();
        this._cancelPendingSearch();
        this._cancelPreview();

        if (this._settings && this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        if (this._ifaceSettings && this._ifaceChangedId) {
            this._ifaceSettings.disconnect(this._ifaceChangedId);
            this._ifaceChangedId = 0;
        }

        this._clipboard.stop();
        this._net.destroy();
        this._dbusSearch.destroy();
        this._frecency.destroy();
        this._recentFiles.reset();
        this._bookmarks.reset();

        if (this._overlay) {
            this._overlay.destroy();
            this._overlay = null;
        }
        this._panel = null;
        this._entry = null;
        this._resultsBox = null;
        this._scrollView = null;
        this._previewScroll = null;
        this._previewPane = null;
        this._monitor = null;
        this._settings = null;
        this._ifaceSettings = null;
        this._lockdownSettings = null;
    }
}
