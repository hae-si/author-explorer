# 梦2记作者关系图

查看梦2记作者之间的音乐使用、贡献和代理实装。选中一位作者，再点击连线即可查看对应的世界、曲目和来源。

在「图例与设置」中可切换自由布局和「按加入年份」。年份视图从上到下按年份排列，横向仍由作者关系和节点斥力决定。作者详情列出年份来源。缺少加入记录时，以有明确日期的首作发表年份估算。两者均缺时，节点出现在「年份未知」一栏。[Yume Wiki 作者列表](https://yume.wiki/2kki/Authors)

## 浏览最新快照

```sh
npm ci
npm run build
npm run preview
```

打开浏览器访问 [本地预览](http://127.0.0.1:4173/)。构建完成后，也可直接在浏览器打开 `dist/index.html`。运行 `npm test` 校验图谱、证据与发布流程。

`npm run wiki:refresh` 读取 Yume Wiki 首页的最新游戏版本、世界目录和作者分类，生成 `data/current.json`。右侧「世界」页签包含历史世界，可筛选本期在游戏内的世界。页面中的「快照与来源」显示采集范围和字段缺口。构建可直接复用本地生成的快照。

- **贡献**。每个当前世界读取 `Has contributing author` 与 `Has primary author`，按贡献者指向主创，每个世界计一次。贡献类别由其他明确资料佐证。
- **音乐使用**。取世界页的 BGM 曲名与作曲者署名，以世界主创指向作曲者。同一世界重复使用同一曲目计一次。
- **代理实装**。保留能与当前目录及主创对应的人工核验记录，证据显示实装发生时的版本。

首作根据世界的首次加入版本排序。同版本的多个首作并列记录。图谱可显示有明确许可的 Yume Wiki 缩略图，待核的图片位置显示作者署名。原 0.124i 样本和来源审阅仍在 `data/pilot.json`。

界面采用 Explorer 风格的全幅画布、搜索候选和折叠页签。Yume Wiki 采录内容按 CC BY-NC-SA 4.0 署名，具体来源和修订可在证据面板查看。开源代码许可见评审版右下角。
## 站内安装与更新

`dist/wiki/README.txt` 说明站内测试页、Gadget、JSON 数据页及许可的安装。先用 `npm run wiki:refresh` 采集，再用 `npm run build` 打包。发布命令 `npm run wiki:publish` 默认为只读预检。实际写入需单独启用 `--apply` 并提供专用账号凭据。GitHub Actions 每次运行会重新采集，定时发布由 `AUTHOR_EXPLORER_AUTO_PUBLISH` 开关控制。历史证据核查用 `npm run sources:check` 生成审阅报告。浏览器预检用 `npm run test:browser`。
