# 梦日记派生作者关系图

从顶部「视图」切换梦2记作者、集体无意识作者、派生作品和派生作者。点击作者或作品查看直接关系，点击边追溯署名、曲目、引用场景和来源。

运行 `npm run build` 后可离线打开 `dist/index.html`，请保留同目录的脚本、样式与图片。

项目维护 **hae-si**。更新日志记录整理 **U.U**。四个视图的节点图像分别取自首个投稿世界（梦2记、集体无意识作者）、标题画面（派生作品）或最早有可用图的作品（派生作者）；图片文件页、署名和权利说明随数据及许可页发布。

[Wiki 部署](https://yume2kkizh.miraheze.org/wiki/梦日记派生作者关系图)

## 四个视图

派生目录、署名与致敬记录已采集到 `data/fangames.json`。运行 `npm run wiki:fangames` 可从本地缓存重建数据。

| 视图      | 数据                                        | 关系                             |
| ------- | ----------------------------------------- | ------------------------------ |
| 梦2记作者   | `data/current.json`、`data/chronicle.json` | 贡献、音乐、互动。代理实装归入互动，保留原始证据和年份筛选。 |
| 集体无意识作者 | `data/unconscious.json`，0.4.11            | 贡献与音乐，按当前世界署名和曲目去重。            |
| 派生作品    | `data/fangames.json`，771 部作品              | 同源双向计数，致敬由引用作品指向被引用作品。         |
| 派生作者    | 同一目录，785 位制作者                             | 合作双向计数，致敬按可明确归属的作品对计数。         |

使用 `npm ci` 安装依赖，`npm run build` 构建，`npm run preview` 打开本地预览。`npm test` 运行单元测试，`npm run test:browser` 检查移动端、Wiki 模拟页和独立包。

`npm run wiki:refresh` 更新梦2记，`npm run wiki:unconscious` 更新集体无意识，`npm run wiki:fangames` 更新派生作品与派生作者；`npm run wiki:thumbnails` 可一次刷新三组世界图与标题图。派生和集体无意识采集依赖 Python 3.9 以上及 curl。新一轮全量采集前另存旧缓存，使用空的 `dist/fangame-sources/` 和 `dist/cu-sources/`。世界图与标题图缓存为本地 256×192 WebP：梦2记和集体无意识使用 `src/assets/thumbs/`，派生作品使用 `src/assets/fangames/`；没有标题图的派生作品（End、Late july, midsummer）与没有首作的作者使用首字占位，详情保留文件页。

`dist/wiki/README.txt` 提供 Gadget 安装说明。两个新增数据页可独立更新，原有 `npm run wiki:publish` 只写梦2记数据页。新视图优先读取对应站内 JSON，失败时使用上次有效快照或随包快照。
