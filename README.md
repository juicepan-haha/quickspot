# QuickSpot

[简体中文](README_zh.md) | English

A fast, rock-solid macOS Spotlight-style launcher for **GNOME Shell 51** — built with **zero Overview patching** and **non-blocking async I/O**.

## Features

- **Instant App & Window Search**: Searches installed desktop apps (with built-in 3,759-character Chinese Pinyin + polyphone matching and frecency ranking) and switches to open windows across workspaces.
- **Non-Blocking File Search & Streaming Preview**: Searches recent files (`recently-used.xbel`) and `$HOME` asynchronously via `fd` / `fdfind` (with `localsearch` fallback). Streams the first 1 KB of text files for instant right-pane preview without blocking the compositor.
- **GNOME Settings & Native System Actions**: Jump straight to GNOME Control Center panels (`wifi`, `display`, `sound`, `appearance`, etc.) or trigger native `SystemActions` (lock, suspend, log out, restart, power off, screenshot, trash).
- **GNOME SearchProvider2 (D-Bus)**: Integrates Calendar, Clocks, Characters, Firefox, etc., honoring GNOME's `org.gnome.desktop.search-providers` preferences, `AutoStart=false`, and per-result icons.
- **Calculator, Unit & Currency Converter**: Safe recursive-descent math evaluator (no `eval`, avoids hijacking ISO dates like `2026-12-07`), unit conversions (`100 km to miles`, `36 c in f`, `16gb -> mb`), and currency conversions (`$100 to cny`, `100 eur to usd`) with live FX rates.
- **Browser Bookmarks & Privacy-Gated Clipboard History**: Reads Chromium-family browser profiles (`Default` + `Profile *` for Chrome, Chromium, Brave, Edge, Vivaldi) asynchronously; type `cb` to browse clipboard history (disabling Clipboard History immediately disconnects monitoring and purges memory).
- **Command Runner, Web Search, Dictionary & Translation**:
  - `> <cmd>`: Run command asynchronously (`Ctrl+Enter` runs in your default terminal)
  - `? <query>`: Direct web search (Google, Bing, DuckDuckGo, Baidu)
  - `dict <word>`: On-demand dictionary definitions
  - `tr <text>` / `fy <text>`: On-demand live translation (with optional HTTP/SOCKS proxy support)
- **Polished Wayland & IME UX**: Full CJK IME preedit compatibility (IBus / Fcitx5), modal security guard (never opens over Polkit authentication dialogs), full `560–1100 px` configurable width, Light/Dark/Auto themes, and `Ctrl+1..9` quick jump.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Space` (configurable) | Toggle QuickSpot |
| `↑` / `↓` / `Tab` / `Ctrl+N` / `Ctrl+P` | Navigate results |
| `Enter` | Open / activate / copy selected result |
| `Ctrl+Enter` | Secondary action (new app window / reveal file in folder / run command in terminal) |
| `Ctrl+1` .. `Ctrl+9` | Jump to and activate result #1–#9 |
| `Esc` | Close QuickSpot |

## Installation

### From GNOME Extensions (Recommended)
Install **QuickSpot** from [extensions.gnome.org](https://extensions.gnome.org/) or via the GNOME Extension Manager app.

### From GitHub Releases
Download `quickspot@wentworth.shell-extension.zip` from the [Releases](https://github.com/juicepan-haha/quickspot/releases) page, then run:

```bash
gnome-extensions install --force quickspot@wentworth.shell-extension.zip
```

Log out and log back in (required on Wayland to load new extensions), then enable **QuickSpot** in Extension Manager or with:

```bash
gnome-extensions enable quickspot@wentworth
```

### From Source
```bash
git clone https://github.com/juicepan-haha/quickspot.git
cd quickspot
make test
make install
```

### Optional Dependency
Installing [`fd`](https://github.com/sharkdp/fd) (`fd` or `fdfind`) makes global `$HOME` file search significantly faster; otherwise QuickSpot automatically falls back to GNOME `localsearch`.

## Privacy & Network Disclosure

QuickSpot performs **zero background telemetry**. Network requests are made strictly on demand:
- **Dictionary / Translation** (`dict`, `tr`, `fy`): queries Youdao / Free Dictionary API / Google Translate / MyMemory only when explicitly invoked, and can be disabled completely in Preferences (**Online Dictionary & Translation**).
- **Live Currency Rates**: queries `open.er-api.com` only when a currency conversion query is typed, cached for 6 hours.

## License

Licensed under the [GNU General Public License v3.0 or later](LICENSE).
