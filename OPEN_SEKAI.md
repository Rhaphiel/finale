# 演出播放和判定

本项目采用 [OpenSekai Atlas 4434d675](https://github.com/Whirlw/opensekai-atlas/tree/4434d675d00c94d4342f1842de650ee80f774369/Assets/Game/Runtime) 的演出规则。上游使用 Unity 和 C#。这里将相关算法移植到 WebView 的 JavaScript 环境，使用 Web Audio 输出声音，沿用 Canvas 绘制和本项目的选曲、结算、剧情解锁规则。[MIT 许可](app/src/main/assets/OpenSekai-LICENSE.txt) 随包分发。

| 上游模块 | 本项目的实现 |
| --- | --- |
| LiveConfig、JudgeWindow、JudgeTuning | `opensekai_engine.js` 使用从 C# 生成的 18 组窗口、60 Hz 参考帧和轨道中心坐标。 |
| LiveClock、InputTimeMapping、AudioClockDrift | 将音频时钟和输入时间换算为毫秒。使用 9 个样本估计漂移。输入时间最多回溯 250 ms。 |
| NoteSpeedRatio、NoteDisplayOffset | `ScrollTimeline` 对毫秒时间轴上的变速区间积分。音符、滑条、提示线采用同一距离和投影函数。 |
| LiveCandidatePipeline、FlickGesture、FlickTailJudge、LiveHoldCoordinator | `LiveSession` 在绘制前处理一帧内的触控，分配同押、跟踪滑键并检查长按接触。 |
| 音频平台适配 | `opensekai_audio.js` 的 `LiveTransport` 等待解码和 AudioContext 恢复后启动。每次停止都会使旧的异步启动请求失效。 |

## 本项目的规则

- 4K 每键占 3 个轨道。相邻音符相差不超过 14 ms 时，手指落在共享边界附近可同时击中两个键。
- 长按计算头部、中途计分点和带滑动的尾键。普通长按松手不单独评分。总分按整数分配到 100 万分。
- 变速是谱面特效。画面按原谱的倍率和时间点计算位移，包括 10000 倍速瞬移、停顿和反向滚动。即使一个变速段短于一帧，也会计入完整位移。音乐进度和判定仍按歌曲时间计算。
- 音乐加载失败时，演出暂停。点击「返回演出」重新加载。正常暂停后从上一帧的音乐位置继续。

## 回归和同步

在仓库根目录运行 `node --test scripts/test_opensekai.cjs`。Android 构建工作流也会执行这组测试。

已生成的窗口表随仓库提交。普通构建可以离线使用它。如果需要核对来源，把上游源码检出到固定版本后运行以下命令。

```powershell
git clone https://github.com/Whirlw/opensekai-atlas.git build/atlas
git -C build/atlas checkout 4434d675d00c94d4342f1842de650ee80f774369
python scripts/sync_opensekai.py build/atlas --check
```

去掉 `--check` 可以重新生成窗口表和许可文件。升级上游时还要人工核对时钟、判定和触控实现。
