# 可运行示例（脱敏版）

这是 `SKILL.md` 里那套「纯静态 + 客户端加密」站点的**最小可运行副本**。
所有内容都是演示数据，没有一处真实信息。

## 跑起来

```bash
cd site
python3 -m http.server 8080
# 打开 http://127.0.0.1:8080/
```

**演示口令：`demo-passphrase-2026`**

必须用 `http://`（或 https）打开，不能双击 HTML 直接看——`crypto.subtle` 在 `file://` 下不可用，
这是浏览器限制，不是 bug。

## 里面有什么

| 文件 | 作用 |
|---|---|
| `index.html` | 唯一页面：门禁 → 手札列表 → 阅读器 / 相册 |
| `assets/js/vault-app.js` | 门禁、解密、渲染、阅读器 |
| `assets/js/letters-studio.js` | 新建手札、双源管理（本地 IndexedDB + 静态分片导出） |
| `assets/js/guestbook.js` | 加密留言板（默认本地存储，可切云端） |
| `assets/js/album.js` | 相册与看图 |
| `items/manifest.enc` | 加密后的清单：标题、署名、分类、文章索引 |
| `items/demo-20260101.enc` | 一封演示信笺的密文分片 |

## 两件必须先理解的事

**一，入口文字也是密文。** 首页那行主标题、副标题、两个署名、三个分类标签，
全都存在 `items/manifest.enc` 里。任何人右键看源码，只能看到一张空壳和一个输入框。

**二，改内容不用改代码。** 新建一封手札后点「导出静态分片」，会下载 `<id>.enc`；
把它放进 `items/`，再把清单里 `items` 数组加一项，刷新即可看到。
清单要重新加密——`SKILL.md` 的 §2.6 写了信封格式和参数。

## 离线与安装（PWA）

| 文件 | 作用 |
|---|---|
| `manifest.webmanifest` | 独立窗口打开（`display: standalone`）、竖屏、主题色与纸底同色 |
| `sw.js` | 两层缓存：外壳 `paper-shell-v1` 装 13 个静态文件；数据 `paper-data-v1` 缓存 `items/*.enc` |
| `assets/icons/*` | 192 / 512 / SVG 三个图标，`purpose: any maskable` |

切到离线后刷新，外壳从缓存出、清单和信笺从数据缓存解，效果与在线一致。

两点要知道：

- **清单是 network-first**：联网时每次重新取并覆盖缓存，断网时回落到缓存。
  所以装好第一次要先联网打开一次，缓存里才有东西。
- **导航请求统一回落到 `index.html`**：单页应用不会出现 404 白屏。

安全区：全站用 `env(safe-area-inset-*)` 做 `max()` / `calc()`，`viewport-fit=cover`
已在 `<meta name="viewport">` 里。iPad / 刘海屏 / 灵动岛都不会压到内容。

## 换掉演示口令

演示口令是公开的，只能用来跑通。真用的时候：

1. 用你自己的短语重新加密 `items/` 下所有分片；
2. 链接里带 `#<短语>` 可以直接解锁；
3. 解锁成功后页面会用 `history.replaceState` 把地址栏里的短语抹掉。

## 许可

代码 MIT，文档 CC BY 4.0。示例内容可随意替换。
