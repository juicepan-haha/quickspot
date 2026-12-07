# QuickSpot

简体中文 | [English](README.md)

一款面向 **GNOME Shell 51** 的 macOS Spotlight 风格高效启动器——**零 Overview 侵入**、**全链路异步无阻塞**。

## 核心特性

- **应用与已打开窗口搜索**：内置 3,759 个 GB2312 一级汉字与常用多音字拼音匹配 + Frecency 智能排序；支持一键切换跨工作区已打开窗口。
- **异步文件搜索与流式预览**：基于 `mtime` 缓存异步加载最近文件（`recently-used.xbel`），并通过 `fd` / `fdfind`（回退 `localsearch`）异步搜索家目录文件；右侧预览栏流式读取文本前 1 KB，避免阻塞桌面合成器。
- **系统设置直达与原生系统动作**：直接跳转 Wi-Fi、显示器、声音、外观等 GNOME 控制中心子面板；接入 GNOME 51 原生 `SystemActions` 执行锁屏、挂起、注销、重启、关机、截图和回收站。
- **GNOME 原生 D-Bus 搜索**：自动接入日历、时钟、字符表、Firefox 等 SearchProvider2，严格遵循系统搜索禁用项、`AutoStart=false` 并还原每条结果专属图标。
- **计算器、单位与实时汇率换算**：安全递归下降表达式求值（无 `eval`，自动避让 `2026-12-07` 等日期搜索），支持长度/重量/存储/时间/速度/温度及货币换算（支持 `$100 to cny`、`¥500 转 usd` 等写法）并自动拉取实时汇率刷新。
- **多配置浏览器书签 & 隐私可控剪贴板**：异步读取 Chrome / Chromium / Brave / Edge / Vivaldi 多配置文件书签；输入 `cb` 检索剪贴板历史，在设置中关闭后立即停止监听并清空内存记录。
- **快捷指令前缀**：
  - `> 命令`：异步执行命令（`Ctrl+Enter` 在默认终端中运行）
  - `? 关键词`：调用默认搜索引擎直达搜索（Google / Bing / DuckDuckGo / 百度）
  - `dict 单词` / `查词 单词`：按需联网查词典
  - `fy 文本` / `tr 文本`：按需实时中英互译（支持自定义 HTTP/SOCKS 代理）
- **深度适配 Wayland 与中文输入法**：完整兼容 IBus / Fcitx5 预编辑候选框；绝不在 Polkit 密码授权框之上弹出；支持 `560–1100 px` 面板宽度调节、浅色/深色/跟随系统主题与 `Ctrl+1~9` 直达。

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+Space`（可在设置页自定义） | 唤起 / 关闭 QuickSpot |
| `↑` / `↓` / `Tab` / `Ctrl+N` / `Ctrl+P` | 上下选择结果 |
| `Enter` | 打开应用、文件、窗口或复制计算/翻译/剪贴板结果 |
| `Ctrl+Enter` | 副操作（应用新建窗口 / 定位文件所在目录 / 命令在终端运行） |
| `Ctrl+1` ~ `Ctrl+9` | 直接触发第 1~9 项结果 |
| `Esc` | 关闭面板 |

## 安装方式

### 从源码打包安装
```bash
git clone https://github.com/juicepan-haha/quickspot.git
cd quickspot
make test
make install
```

### 从 GitHub Releases 安装
下载 `quickspot@wentworth.shell-extension.zip` 后运行：
```bash
gnome-extensions install --force quickspot@wentworth.shell-extension.zip
```
在 Wayland 下**注销并重新登录**后启用即可。推荐安装 `fd`（`sudo pacman -S fd` 或 `sudo apt install fd-find`）以获得极速全局文件搜索。

## 隐私与网络说明

本扩展**不包含任何遥测或后台上报**：
- 词典与翻译仅在用户输入 `dict` / `fy` / `tr` 前缀时按需请求接口，可在设置中彻底关闭。
- 实时汇率仅在输入货币换算时按需请求 `open.er-api.com` 并本地缓存 6 小时。

## 开源协议

基于 [GNU General Public License v3.0 or later](LICENSE) 协议开源。
