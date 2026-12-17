# 声の軌跡 · Trail of Voices

Windows x64 本地人声分离工具。导入音频或视频，提取对白，按字幕或语音活动切句，结合角色参考音频校对并导出训练素材。

| 分离模型 | 项目输出 |
| --- | --- |
| HTDemucs | 人声 |
| HTDemucs FT | 使用微调后的人声权重提取人声 |
| Bandit v2 | 对白、音乐和音效，可切换试听 |

支持 CPU 和 NVIDIA CUDA 12.8。首页可手动选择资源目录、下载模型或导入已有权重。模型计算和音频处理在本地进行。角色声纹比对用于辅助归类，同时说话的片段仍需人工复核。

[使用说明](使用说明.md) 包含模型选择、切句、参考库和导出步骤。

## 从源码运行

仓库提供源码，不含便携运行时、模型权重和用户项目。下面的命令在仓库根目录的 PowerShell 中执行。

1. 准备 Windows x64、Microsoft Edge WebView2、Rust MSVC 工具链、Visual Studio C++ 生成工具和 Windows SDK。
2. 在 `runtime/python/` 放置独立的 Python 3.10 x64 环境，包含 `python.exe`、标准库、Tk 和 pip。将 `ffmpeg.exe` 和 `ffprobe.exe` 放到 `runtime/ffmpeg/`。如果需要支持未安装 WebView2 的电脑，请另备微软引导程序 `runtime/MicrosoftEdgeWebview2Setup.exe`。
3. 安装 Python 依赖。清单按本机可运行环境整理，PyTorch 和 torchaudio 由应用按用户选择单独配置。使用独立环境，避免影响系统 Python。

```powershell
& .\runtime\python\python.exe -m pip install --no-deps -r requirements.txt
```

4. 角色切句需要在 `models/` 中提供 `silero.onnx`、`eres2net.onnx`、`campplus.onnx`。文件校验值见 [backend/environment.py](backend/environment.py) 中的 `BUNDLED`。只做整轨人声提取可跳过这一步。
5. 构建桌面程序并运行。

```powershell
cargo build --manifest-path shell/Cargo.toml --release --locked
Copy-Item -LiteralPath .\shell\target\release\voicestudio.exe -Destination .\声の軌跡.exe
& .\声の軌跡.exe
```

6. 在首页选择计算环境和一个分离模型。按需下载或从本地导入。使用日语自动转写时另需 Whisper small。

## 代码结构

- `shell/` 是 Tauri 2 与 Rust 桌面窗口，负责启动和关闭本地服务。
- `web/` 包含首页、设置、分离提取、音频播放器和角色校对界面。
- `backend/` 包含 FastAPI 服务、资源管理、独立推理进程和导出逻辑。
- `vendor/bandit_v2/` 是适配的 Bandit v2 推理代码，附带上游许可与修改说明。

## 许可

项目许可见 [LICENSE](LICENSE)。Bandit v2 的第三方代码与模型许可见 [NOTICE](vendor/bandit_v2/NOTICE) 和 [Apache 2.0 许可](vendor/bandit_v2/LICENSE)。各模型权重单独获取，按各自许可使用。
