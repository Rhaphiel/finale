# 排位群终章

「pjsk 国服排位交流小窝」第五次群活动的 Android 玩法原型。

- 剧情支持上一句、下一句、自动播放、剧情记录、结尾选项和本地进度。
- 小游戏有发言者竞猜和四键节奏练习。键盘使用 D、F、J、K，触屏使用轨道下方按键。
- 示例剧情、题面和四键谱面为原创。正式内容可在 `app/src/main/assets/app.js` 的内容配置中替换。

## 预览和构建

- 电脑浏览器可直接打开 `app/src/main/assets/index.html`，手机调试包内包含完整页面资源，支持离线体验。
- 将本目录作为 GitHub 仓库根目录。推送后「Android APK」工作流会构建调试包，也可从 Actions 手动运行。成功后从运行页面的 Artifacts 下载 `rank-finale-debug-apk`，解压即可得到 APK。
- 本地构建使用 Python 3、JDK 17、Android SDK Platform 34 和 Build Tools 34.0.0。在项目根目录执行并按本机路径调整：

```powershell
python scripts/build_apk.py --sdk 'D:\android-sdk' --jdk 'C:\Program Files\Java\jdk-17'
```

本地输出为 `build/rank-finale-debug.apk`。GitHub Actions 使用同一个构建脚本。

## 题库接入

正式题库接入时，以填完的昵称映射为准。清空或删除的条目以及三张群成员统计截图不参与出题。当前原型未携带工作簿、群相册截图或真实聊天正文。

## 原创场景

`app/src/main/assets/media/night-room.webp` 使用内置图像生成工具创作，随后转为 WebP。

> Wide 16:9 landscape environment painting for the title screen and reading background of an original Chinese indie visual novel about an online rhythm game community. A small inviting music room at the edge of a city on a winter night, imagined as the physical form of a long-running chat room. The right half of the frame has a huge rain-streaked picture window looking out on a violet-blue city skyline, warm peach desk lights, a quiet original anonymous figure in a loose dark hoodie seen from behind sitting at the window, a pair of headphones beside a compact four-key controller, a few pinned instant photos and paper stars. Left third should be quiet dark indigo wall with painterly detail and negative space for separately rendered title and actions; all artwork on right remains rich and sharply composed, with deep shadow and luminous lilac, copper pink and turquoise lights. High-end anime-inspired hand-painted story background, atmospheric cinematic depth, inviting bittersweet mood, believable lived-in objects, no text, no UI, no game logos, no known characters, no watermarks. Clean all edges for full bleed use.

## 过场动画（解禁 / 失败）

`app/src/main/assets/cutscene.js` 用 Canvas 2D 实时绘制两段原创过场，配乐由 Web Audio 合成（OfflineAudioContext 预渲染成一条音轨），不再使用 `<video>`：

- `unlock`（约 19.6 秒）：ADIEU 达成 FC/AP 后离开结算界面时播放，结束时白闪接入 `YOUNITHM`。
- `failed`（约 8.6 秒）：`YOUNITHM` 通关前血量归零时播放。看完一次之后，再次失败可点击屏幕跳过。

文案、群友昵称和语录都在文件开头的 `CONTENT` 里，改完记得递增 `index.html` 的 `?v=`。每一帧只由时间决定，因此可以用 `FinaleCutscene.renderFrame()` 和 `FinaleCutscene.renderAudio()` 离线导出成视频，导出结果与游戏内画面逐帧一致。

## 判定模拟插件（QA · JUDGE SIM）

`app/src/main/assets/judge_sim.js` 是给开发者自测判定使用的悬浮插件：默认隐藏，在标题页左上角版本号连点 7 下（或 URL 加 `?judgesim=1` / `#judgesim`）唤出 `SIM` 圆钮与面板。打开「自动输入」后，进入 LIVE 会在合适的时刻向判定区派发模拟的 `PointerEvent`（点击 / 滑动 / 长按），走游戏真实的判定链路，可用于验证谱面、判定窗口与输入处理。

详细用法、实现与验证记录见 [JUDGE_SIM.md](JUDGE_SIM.md)。
