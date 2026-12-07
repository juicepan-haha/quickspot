import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {initTranslator} from './lib/i18n.js';
import {QuickSpotPopup} from './lib/popup.js';
import {migrateLegacyShortcut} from './lib/searchUtils.js';

const SHORTCUT_KEY = 'quickspot-toggle-shortcut';

export default class QuickSpotExtension extends Extension {
    enable() {
        initTranslator(str => this.gettext(str));
        this._settings = this.getSettings();
        migrateLegacyShortcut(this._settings);
        this._popup = new QuickSpotPopup(this._settings);

        Main.wm.addKeybinding(
            SHORTCUT_KEY,
            this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.SYSTEM_MODAL,
            () => this._popup?.toggle(),
        );
    }

    disable() {
        Main.wm.removeKeybinding(SHORTCUT_KEY);

        if (this._popup) {
            this._popup.destroy();
            this._popup = null;
        }
        this._settings = null;
        initTranslator(null);
    }
}
