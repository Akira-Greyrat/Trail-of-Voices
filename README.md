# 声の軌跡 · Trail of Voices

[0.6.2 预览版的启动方式与架构说明](desktop/README.md) · 新界面使用独立入口和 `data-preview` 数据目录，原版入口继续可用。

Windows x64 本地 AI 语音工作站。支持人声分离、语音生成、音色管理、角色 LoRA 训练和多角色有声书制作。

## 分离提取

导入音频或视频，提取对白，按字幕或语音活动切句，结合角色参考音频校对并导出训练素材。

| 分离模型 | 项目输出 |
| --- | --- |
| HTDemucs | 人声 |
| HTDemucs FT | 使用微调后的人声权重提取人声 |
| Bandit v2 | 对白、音乐和音效，可切换试听 |

支持 CPU 和 NVIDIA CUDA 12.8。首页可手动选择资源目录、下载模型或导入已有权重。模型计算和音频处理在本地进行。角色声纹比对用于辅助归类，同时说话的片段仍需人工复核。

[使用说明](使用说明.md) 包含模型选择、切句、参考库和导出步骤。

## 语音生成与音色库

首次生成时按需启动一个独立 Python 工作进程，连续生成复用同一底模。空闲 10 分钟、手动释放或开始分离处理时回收。空闲释放与显存保护见 [桌面端说明](desktop/README.md#044-预加载与显存保护)。

首页的「生成与训练」单独管理 Irodori 环境。生成使用用户选择的 Irodori TTS Desktop 自带的 Python 与 Irodori 推理库，支持 v5 Small 和 v4.1 Small。需要 NVIDIA CUDA，推理进程在本机离线运行。下载的计算环境和模型默认存入 `resources/tts/`。应用不分发 Irodori Desktop，自带的分离功能可独立使用。

0.6.2 更新「有声书」，支持分栏剧本、行内角色切换、选区试听、精确静音间隔、单句重录与版本回选、整章试听和 WAV/SRT 导出。详见 [有声书操作说明](desktop/README.md#062-有声书)。

音色库支持参考录音、分离后的单句和 LoRA 目录或 ZIP 包。v5 生成页提供语气、声音、停顿标记和声音描述。在右侧参数栏直接输入引导强度、采样步数、种子与时长。生成参数、提示词和参考文件按音色与版本自动保存。开启「逐行生成」即可按非空行批量提交，标题栏的「任务队列」支持查看进度、逐条取消或全部取消。生成历史位于输出下方，支持按台词或音色搜索、复用参数和导出 WAV。0.6.2 预览版支持训练环境检查、一步试训练和单角色训练项目管理、台词复核、非破坏性裁剪、语速错配筛查、单条转写对照与有效时长统计，可直接导入校对后的角色片段或本地录音，支持 v5 Small 角色 LoRA 训练、断点续训、损失曲线、剩余时间预估、检查点对比试听、入库和清理。详见 [使用说明](使用说明.md)。

## 从源码运行

仓库提供源码，不含便携运行时、模型权重和用户项目。下面的命令在仓库根目录的 PowerShell 中执行。

1. 准备 Windows x64、Microsoft Edge WebView2、Rust MSVC 工具链、Visual Studio C++ 生成工具和 Windows SDK。
2. 在 `runtime/python/` 放置独立的 Python 3.10 x64 环境，包含 `python.exe`、标准库、Tk 和 pip。将 `ffmpeg.exe` 和 `ffprobe.exe` 放到 `runtime/ffmpeg/`。如果需要支持未安装 WebView2 的电脑，请另备微软引导程序 `runtime/MicrosoftEdgeWebview2Setup.exe`。
3. 安装 Python 依赖。清单按本机可运行环境整理，PyTorch 和 torchaudio 由应用按用户选择单独配置。使用独立环境，避免影响系统 Python。

```powershell
& .\runtime\python\python.exe -m pip install --no-deps -r requirements.txt
```

4. 角色切句需要在 `models/` 中提供 `silero.onnx`、`eres2net.onnx`、`campplus.onnx`。文件校验值见 [backend/environment.py](backend/environment.py) 中的 `BUNDLED`。只做整轨人声提取可跳过这一步。
5. 使用 Node.js 22.12+ 和 npm 构建新版界面，再编译桌面程序。默认启用 `preview`。

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop run build
cargo build --manifest-path shell/Cargo.toml --release --locked
Copy-Item -LiteralPath .\shell\target\release\voicestudio.exe -Destination '声の軌跡 0.6.2 预览.exe'
& '.\声の軌跡 0.6.2 预览.exe'
```

6. 在首页选择计算环境和一个分离模型。按需下载或从本地导入。使用日语自动转写时另需 Whisper small。

## 兼容界面控件

便携版已包含 React 和 Radix Primitives 的本地构建产物。运行时无需安装 Node.js 或联网加载控件。修改 `ui/controls.jsx` 后，在仓库根目录用 Node.js 和 npm 重新构建。

```powershell
npm --prefix ui ci
npm --prefix ui run build
```

构建会更新 `web/controls.js` 和 [第三方许可清单](web/controls.NOTICE.txt)。样式在 `web/controls.css` 中维护。

## 代码结构

- `shell/` 是 Tauri 2 与 Rust 桌面窗口，负责启动和关闭本地服务。
- `desktop/` 是默认的 React 与 TypeScript 界面，包含有声书编辑器和桌面回归测试。
- `web/` 包含兼容界面和新版共用的主题样式。
- `backend/` 包含 FastAPI 服务、资源管理、独立推理进程和导出逻辑。
- `vendor/bandit_v2/` 是适配的 Bandit v2 推理代码，附带上游许可与修改说明。

## 许可

项目许可见 [LICENSE](LICENSE)。Bandit v2 的第三方代码与模型许可见 [NOTICE](vendor/bandit_v2/NOTICE) 和 [Apache 2.0 许可](vendor/bandit_v2/LICENSE)。各模型权重单独获取，按各自许可使用。
