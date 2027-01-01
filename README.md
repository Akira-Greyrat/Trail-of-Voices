<p align="center">
  <img src="docs/images/cover.png" width="100%" alt="声の軌跡 · Trail of Voices">
</p>

<p align="center">
  <strong>简体中文</strong>　·　<a href="README.en.md">English</a>　·　<a href="README.ja.md">日本語</a>
</p>

<h1 align="center">声の軌跡 · 本地 AI 语音工作站</h1>

<p align="center">用横排或竖排阅读 EPUB 和 TXT。把喜欢的章节转成多角色有声书，逐句试听，导出音频和同步字幕。</p>

<p align="center">
  <code>Windows x64</code>　<code>v0.7.1</code>　<a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <a href="#start">快速开始</a>　·　<a href="#reader">导入电子书</a>　·　<a href="#script">试做一章</a>　·　<a href="#tour">界面导览</a>　·　<a href="#build">源码构建</a>
</p>

![《海の向こうの駅》的章节剧本，逐句分配角色，右侧调整当前句的表演提示和采样参数](docs/images/chapter.png)

**哪句没读好，就重录哪句。** 点击句首的时间试听，在「录音版本」里比较不同演绎，也可以直接导入自己的录音。选好版本后，整章试听、WAV 和 SRT 都使用同一套台词顺序与静音间隔。

<a id="start"></a>
## 快速开始

**v0.7.1**　可在书架上按标签、收藏和阅读状态整理书籍，搜索正文，添加书签。阅读设置和全局设置中的「生成与阅读」都可以修改阅读快捷键。导入 WAV 或 MP3 时，同目录下的同名 UTF-8 SRT 会自动载入。没有字幕也能按时间续听。

在「有声书 → 封面与插图」中添加本地图片，或选中台词点「插图」。右键书名导出可继续编辑的 `.book.zip`，封面和插图随包保存，可选择是否包含音色资源。

**Windows x64 · v0.7.1**　[安装版 EXE](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-0.7.1-Windows-x64-Setup.exe) · [便携版 ZIP](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-0.7.1-Windows-x64-Portable.zip) · [发行说明](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/tag/v0.7.1)

**运行包**　[V5](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-Runtime-v5-Windows-x64.zip) · [V4.1](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-Runtime-v4.1-Windows-x64.zip) · [使用说明](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Runtime-Guide.txt)

运行包支持按需导入。新增 GitHub 项目收藏、README 本地缓存和语言统计，阅读器支持仿真翻页和独立插图页。

安装版按当前用户安装，从开始菜单启动。卸载保留项目与下载资源。

**已有便携包**　将完整文件夹解压到可写目录，双击 `声の軌跡 0.7.1.exe`。请保留旁边的运行时和资源目录。若从 GitHub 获取的是源码，请先按[构建步骤](#build)准备环境。

在首页选择 Irodori、RVC、Seed-VC 或有声书制作。首次选择会进入对应的配置引导。左侧「环境配置」可随时检查文件、关联已有资源或按需下载安装。

| 想做什么 | 从哪里开始 | 需要准备 |
| --- | --- | --- |
| 阅读 EPUB 或 TXT | 阅读 → 导入书籍 | 本地电子书，阅读无需显卡加速或语音模型 |
| 阅读剧本或导入现成录音 | 有声书 → 阅读 | 本地书稿。逐句导入录音即可听读，无需配置生成模型 |
| 从音视频提取对白 | 环境配置 → 分离提取 | CPU 或 NVIDIA CUDA 12.8 计算环境，任选一个分离模型 |
| 生成日语语音 | 首页 → Irodori | NVIDIA CUDA、PyTorch、日语编解码器和一个可用底模 |
| 转换对白或歌声 | 首页 → RVC | 配置换声环境，翻唱时从音色库选择 RVC 音色 |
| 用参考录音翻唱 | 首页 → Seed-VC | 清晰的单人录音和歌声转换模型，可复用现有换声环境 |
| 按章节配音 | 首页 → 有声书制作 | 与 Irodori 共用合成环境，编辑书稿无需安装底模 |
| 训练角色 LoRA | 训练 → 训练环境 | 标准版 V5 Small 或 V4.1 Small，已校对的单角色录音和台词 |

> 在「生成与训练」左侧选择 V5 或 V4，右侧逐项导入或下载运行包、PyTorch、日语编解码器和底模。运行包支持 ZIP 或已解压目录。各组件可位于不同目录。

<a id="reader"></a>
## 从电子书到有声书

打开「阅读 → 导入书籍」，也可以把多本书拖到书架。试读 [EPUB《海の向こうの駅》](docs/examples/station.epub) 或 [TXT《潮待ちの灯台》](docs/examples/tide.txt)。书架支持按书名、作者搜索，按格式筛选，并单独记录每本书的进度。

![书架上的 EPUB、TXT 和有声书及各自的阅读进度](docs/images/shelf.png)

**EPUB 2 / 3**　支持未加密的流式电子书，单本上限 160 MB。按书内顺序读取章节、插图和常见振假名。点击正文空白处，在阅读设置中切换横竖排、分页或连续滚动。有注音的章节可以隐藏或显示假名。

![竖排阅读与振假名显示设置](docs/images/epub.png)

**TXT**　单本上限 32 MB。先看预览，遇到乱码可切换 UTF-8、UTF-16、GB18030、Shift-JIS 或 Big5。默认自动分章，也可以输入 `第{n}話` 等标题规则。

<details>
<summary>查看 TXT 编码与分章预览</summary>

<img src="docs/images/import.png" width="460" alt="批量导入时逐本检查编码和章节">

</details>

选中文字后右键可查日中词典或生成配音，两项功能分别需要词库和生成环境。想制作整章时，右键书籍或章节，选择「全书转为有声书 / 本章转为有声书」。新项目会复制封面、所选范围的插图和正文。初始角色为旁白，随后可分配角色并生成录音。原书和阅读进度都会保留。

<a id="script"></a>
## 试做一章《海の向こうの駅》

1. 打开「有声书」，创建书籍。在「导入剧本」中粘贴下面的片段，或用「选择 TXT」载入[完整示例剧本](docs/examples/station.txt)，点击「追加到本章」。
2. 给澪和蓮分配音色。右键角色可设定默认生成参数，单句修改只影响这一句。暂时没有音色时可以先选「基础音色」。
3. 点击「补齐配音」，或在单句的「录音版本」里导入音频。每句都有可用录音后，点击「整章试听」或「导出 WAV + SRT」。

```text
@pause 0.4
[旁白] 雨が上がると、海の向こうに小さな駅が現れた。
[pause 0.6]
[澪] ねえ、あの灯り、昨日も見えた？
[蓮] ううん。あそこはずっと海だったよ。
```

`@pause 0.4` 设定默认句间静音。独占一行的 `[pause 0.6]` 把前一句后的静音改成 0.6 秒。要让角色听起来犹豫，可以用「停顿」表演标记。要控制字幕时间轴上的精确留白，请用「间隔」。

如果已有小说原文，可将[剧本整理提示词](AI提示词.md)和原文交给自己选择的 AI，再把结果粘贴回编辑器。也可以从头手写剧本。

<a id="tour"></a>
## 界面导览

### 先听一句，再决定整章的声音

在「生成」中试读同一句台词，调整表演提示、引导强度、采样步数和种子。生成历史可按台词或音色搜索，回填会一并恢复原台词和参数。开启「逐行生成」后，可从标题栏查看或取消任务。

![生成页中的试读台词、输出波形、历史记录和参数设置](docs/images/generation.png)

| 底模 | 表演控制 | 使用 LoRA |
| --- | --- | --- |
| V5 Small | 参考音频或文字描述音色，支持行内语气、声音和停顿 | 使用匹配的标准版 |
| V4.1 Small / V4 Large | 参考音频，语气等指示写入整句表演提示 | 匹配各自底模，标准版和低显存版均可 |

音色库支持参考录音、分离后的片段和 LoRA 文件夹或 ZIP 包。可按标签和分组整理，试听多段参考音频，或单独备份音色。连续生成会复用已加载的底模。

### 多语种语音生成

在「分离提取 → 对白提取」启用 Whisper 后，默认逐句检测原文语言，也可手动指定。审听时可对单句重新转写并比较候选。选中清晰的单人片段，点「用于多语种生成」，即可将该句人声和原文存入音色库并带到生成页。跨语言朗读时请填写目标语言的台词，参考文本建议留空。

在首页选择「多语种生成」进入首次配置引导。之后可在「环境配置 → 生成与训练 → 多语种生成」点「再次引导」。[使用说明](使用说明.md#用-mcp-生成多语种配音)中有 MCP 调用示例。

在「环境配置 → 生成与训练 → 多语种生成」中，选择运行包并点击「自动下载安装」。CUDA 版会自动下载同版本的程序包和运行库，通过 SHA-256 校验后一起解压到软件目录下的 `runtime/qwen/v0.9.3/<运行包>`，并切换计算设备。所有多语种模型共享此运行包。右侧选择一个模型，点击「自动下载安装」即可下载并关联对应的 Q8 GGUF，保存在 `resources/tts/qwen/<模型目录>`。两项独立安装，仅在确认后开始下载。暂停后再次点击安装可继续下载。

也可以手动下载安装。首次配置时，左侧「下载运行包」会展开。按设备选择 [audio.cpp v0.9.3 的 Windows x64 发行包](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.3)。Vulkan 和 CPU 版只需解压程序包。NVIDIA CUDA 版需同时下载同版本的程序包和运行库，将两个 ZIP 解压到同一目录，确保 DLL 与 `audiocpp_server.exe` 同级。点「导入程序」选择这个文件。更换运行包时请使用独立目录，避免混用不同版本的动态库。

关联一次 [audio.cpp](https://github.com/0xShug0/audio.cpp) 的 `audiocpp_server.exe`，保留同目录配套动态库。选择该版本支持的 Vulkan、CUDA 或 CPU。独立运行，无需安装 Irodori。选择模型后，点「模型下载页」查看对应的 [GGUF 文件](https://huggingface.co/audio-cpp/audio.cpp-gguf)，按需下载并导入一种即可。

| 模型 | Q8 文件约占 | 本应用支持的语言 | 可用控制 |
|---|---|---|---|
| Qwen3-TTS 12Hz 0.6B Base | 1.99 GB | 中、英、日、韩、法、德、西、葡、意、俄 | 语言、参考文本、温度、种子 |
| Qwen3-TTS 12Hz 1.7B Base | 2.70 GB | 同上 | 同上，占用更多内存 |
| IndexTTS 2.5 | 3.50 GB | 中、英、日、西 | 语言、情绪描述、温度、种子 |
| CosyVoice3 | 2.26 GB | 中、粤、英、日、韩、德、西、法、意、俄 | 自动判断语言、种子，可选表演提示或参考文本 |

文件大小与实际显存占用有差异。配置页按权重文件大小加 0.5 GiB 估算冷启动显存，运行时还会受到文本长度和计算后端影响。显存不足可用 CPU。

各模型独立保存路径。可将运行程序和配套文件放在 `runtime/qwen/`，模型放在 `resources/tts/qwen/` 供自动查找。关联了标准 GGUF 模型目录中的文件后，也会检查同级已知模型目录。

在「生成」选择模型和带录音的音色，或导入一段单人干声。建议使用 3–15 秒录音，最多读取前 30 秒。直接输入目标语言原文，合成不会翻译台词。跨语言建议留空参考文本，同语种可在支持的模型中填入录音原文。

此模式只使用录音，不加载 Irodori LoRA、说话人嵌入、表演标签或日语发音词典。支持逐行排队、试听、质检、复用参数和导出 WAV。有声书和训练流程维持原有引擎。

### 内置音色

在「音色库 → 内置」试听丰川祥子（V5 Small）和藤田琴音（V4.1 Small），每款都有 5 段参考音频。要修改音色，先复制一份。

![音色库的内置分组与五段参考音频](docs/images/voices.png)

### 让「小鳥遊澪」读作「たかなしみお」

在「发音词典」里分别添加 `小鳥遊 → たかなし` 和 `澪 → みお`。本书词条优先，同一范围优先匹配长词。用同一个种子对比试读，保存前可查看受影响的台词。书稿和字幕保留原字，已选录音也会保留。

![日语发音词典中的本书词条与假名试读预览](docs/images/dictionary.png)

### 从制作者切换到听众

进入「阅读」，先选书，再选章。点击一句话从那里播放，按空格暂停或继续。每本书单独记忆进度，手动翻页和听读同步。点击空白处可选横排或竖排、分页或连续滚动，调整字体、间距、四边留白和配色，也可独立开关章节名和播放状态。只要有一句有效配音，就能在阅读设置顶部点击「播放」，未配音的句子会自动跳过。

| 逐句高亮与点句跳播 | 点击空白处唤出阅读设置 |
| --- | --- |
| [![沉浸阅读](docs/images/reading.png)](docs/images/reading.png) | [![竖排与暖纸配色预览](docs/images/preferences.png)](docs/images/preferences.png) |

### 从一段录音准备训练素材

「分离提取」可用 HTDemucs 或 HTDemucs FT 提取人声，也可用 Bandit v2 分出对白、音乐和音效。按字幕或语音活动切句后，用角色参考录音辅助归类。多人重叠的片段建议逐条复听。

在「训练 → 数据分析」查看可训练时长、片段分布、重复台词和异常语速。点击柱状图可直接复听对应录音。校对后再训练，支持断点续训、检查点对比试听和保存至音色库。

![训练数据分析，展示有效时长、时长分布与建议复听的问题](docs/images/training.png)

### 备份与自动化

在「设置 → 数据管理」备份或迁移本地书库和录音。外部素材与模型请另行保存。可按需开启最小化到托盘和任务完成通知。

本地 MCP 服务默认关闭。连接可信客户端后，可单独授权配音生成、制作与导入导出。歌曲分离、翻唱、混音、歌词校对、GitHub 收藏标签和有声书制作的调用步骤见[使用说明](使用说明.md)。

<a id="build"></a>
## 从源码构建

仓库提供源码，运行时和权重需单独准备。在 Windows x64 上安装 WebView2、Node.js 22.12+、npm、Rust MSVC 工具链、Visual Studio C++ 生成工具和 Windows SDK。以下 PowerShell 命令均在仓库根目录执行。

如需打包内置音色，请从同版本便携包复制整个 `builtin-voices/` 到仓库根目录。源码仅含音色元数据与校验清单。

1. 把独立的 Python 3.10 x64 环境放在 `runtime/python/`，包含 `python.exe`、标准库、Tk 和 pip。将 `ffmpeg.exe` 与 `ffprobe.exe` 放在 `runtime/ffmpeg/`。
2. 安装 [Python 依赖](requirements.txt)。PyTorch 和 torchaudio 由应用另行配置。

```powershell
& .\runtime\python\python.exe -m pip install --no-deps -r requirements.txt
```

3. 如需角色切句，在 `models/` 中放入 `silero.onnx`、`eres2net.onnx` 和 `campplus.onnx`。校验值见 [BUNDLED](backend/environment.py)。只提取整轨人声时可跳过。日语自动转写另需 Whisper small。
4. 构建前端和Tauri 桌面端。

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop run build
cargo build --manifest-path shell/Cargo.toml --release --locked
Copy-Item -LiteralPath .\shell\target\release\voicestudio.exe -Destination '声の軌跡 0.7.1.exe'
& '.\声の軌跡 0.7.1.exe'
```

<details>
<summary>代码结构、兼容界面与测试</summary>

- [shell](shell/) 负责 Tauri 2 窗口、原生音频播放与本地服务生命周期。
- [desktop](desktop/) 是 React 与 TypeScript 界面，含桌面回归测试。
- [backend](backend/) 包含 FastAPI 服务、任务队列、Python 推理进程和导出逻辑。
- [web](web/) 提供兼容界面和共享主题。若修改了 `ui/controls.jsx`，运行以下命令更新 `web/controls.js` 与[第三方许可清单](web/controls.NOTICE.txt)。

```powershell
npm.cmd --prefix ui ci
npm.cmd --prefix ui run build
```

便携包如需在缺少 WebView2 的电脑上引导安装，请准备 `runtime/MicrosoftEdgeWebview2Setup.exe`。更多构建和验证步骤见[桌面端说明](desktop/README.md)。

</details>

## 数据与许可

推理、音频处理和导出在本机进行。0.7.1 延续原有的 `data-preview/` 目录和自定义数据路径。升级前请退出正在运行的版本并备份项目。使用外部 AI 整理剧本时，请自行确认可分享的内容。

[使用说明](使用说明.md) · [桌面端说明](desktop/README.md) · [报告问题](https://github.com/Akira-Greyrat/Trail-of-Voices/issues)

项目采用 [GNU AGPL v3](LICENSE)。Bandit v2 适配代码见 [NOTICE](vendor/bandit_v2/NOTICE) 和 [Apache 2.0 许可](vendor/bandit_v2/LICENSE)。各模型权重遵循各自条款。请只使用获得授权的录音、音色和文本。
