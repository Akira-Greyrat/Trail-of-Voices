<p align="center">
  <img src="docs/images/cover.png" width="100%" alt="声の軌跡 · Trail of Voices">
</p>

<p align="center">
  <a href="README.md">简体中文</a>　·　<strong>English</strong>　·　<a href="README.ja.md">日本語</a>
</p>

<h1 align="center">Trail of Voices · 声の軌跡</h1>

<p align="center">Read EPUB and TXT books in horizontal or vertical layouts. Turn a chapter into a Japanese audiobook, compare takes line by line, and export audio with timed subtitles.</p>

<p align="center">
  <code>Windows x64</code>　<code>v0.7.1</code>　<a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <a href="#start">Quick start</a>　·　<a href="#reader">Import a book</a>　·　<a href="#script">Try a scene</a>　·　<a href="#tour">Screenshots</a>　·　<a href="#build">Build from source</a>
</p>

![The Station Across the Sea with three speaking roles, line timings, and performance controls](docs/images/chapter.png)

**One line sounds off? Record just that line again.** Click its timestamp to listen, compare saved takes, or import your own recording. Chapter playback, the WAV mix, and SRT subtitles all follow the same sequence and gaps.

<a id="start"></a>
## Quick start

**v0.7.1**　Organize your shelf with tags, favorites, and reading status. Search inside books, add bookmarks, and customize shortcuts in the reader or the app settings. When importing WAV or MP3, put a UTF-8 SRT with the same base name alongside it for synchronized captions. Playback resumes by time even without captions.

Add local images in **有声书 → 封面与插图**, or select a line and click **插图**. Right-click the book title to export an editable `.book.zip` project with its cover and illustrations. Voice assets are optional.

**Windows x64 · v0.7.1**　[Installer EXE](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-0.7.1-Windows-x64-Setup.exe) · [Portable ZIP](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-0.7.1-Windows-x64-Portable.zip) · [Release notes](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/tag/v0.7.1)

**Runtime kits**　[V5](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-Runtime-v5-Windows-x64.zip) · [V4.1](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Trail-of-Voices-Runtime-v4.1-Windows-x64.zip) · [Runtime guide](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/Runtime-Guide.txt)

Import speech runtimes on demand. GitHub favorites include cached READMEs and language statistics. The reader supports page curl and full-page illustrations.

The installer adds a Start menu shortcut for the current user. Uninstalling keeps projects and downloaded resources.

**With a portable build**, extract the entire folder to a writable location and launch `声の軌跡 0.7.1.exe`. Keep the runtime and resources alongside the executable. If you downloaded the repository as a ZIP, start with [Build from source](#build).

The desktop interface is in Simplified Chinese. The labels below match the app. Select a workflow on **首页** (Home) for a first-use walkthrough. Open **环境配置** (Environment) to check installed resources.

| Goal | Open | What you need |
| --- | --- | --- |
| Read EPUB or TXT files | 阅读 → 导入书籍 | A local book. Reading requires no GPU acceleration or voice model |
| Read or listen to your recordings | 有声书 → 阅读 | A saved script. You can import audio per line without a synthesis model |
| Isolate dialogue from audio or video | 环境配置 → 分离提取 | CPU or NVIDIA CUDA 12.8 runtime and one separation model |
| Synthesize Japanese speech | 首页 → Irodori | NVIDIA CUDA, PyTorch, the Japanese codec, and one base model |
| Train a character LoRA | 训练 → 训练环境 | Standard V5 Small or V4.1 Small, recordings of one speaker, and verified transcripts |

> Choose 生成与训练 → 导入运行包 and select a V5 or V4.1 runtime ZIP directly. Each kit includes Python and the inference and training scripts. Download PyTorch, the Japanese codec and a base model on the home page. The app installs them automatically. Existing custom environments are still supported.

<a id="reader"></a>
## From ebook to audiobook

Choose **阅读 → 导入书籍** or drag several files onto the shelf. Try [The Station Across the Sea (EPUB)](docs/examples/station.epub) or [The Lighthouse at Low Tide (TXT)](docs/examples/tide.txt). Search by title or author, filter by format, and resume each book where you left off.

![Bookshelf with separate progress for ebooks and audiobooks](docs/images/shelf.png)

**EPUB 2 and 3**　Open unencrypted, reflowable books up to 160 MB. The reader follows the book’s reading order and preserves local illustrations and common ruby annotations. Click a blank area to switch writing direction, choose pages or continuous scrolling, and toggle furigana in annotated chapters.

![Vertical Japanese text with furigana and reading controls](docs/images/epub.png)

**TXT**　Preview files up to 32 MB. If characters look wrong, try UTF-8, UTF-16, GB18030, Shift-JIS or Big5. Use automatic chapter detection or enter a heading pattern such as `第{n}話`.

<details>
<summary>Preview encoding and chapter detection</summary>

<img src="docs/images/import.png" width="460" alt="Checking each file in a batch import">

</details>

Right-click selected text to look up a Japanese word in Chinese or hear it spoken. These actions require the dictionary and speech runtime respectively. To start an audiobook, right-click a book or chapter and choose **全书转为有声书 / 本章转为有声书**. The new project copies the cover, illustrations in the selected range, and text. All lines start with the narrator. Cast other characters and generate audio there. Your book and progress stay intact.

<a id="script"></a>
## Try a scene from *The Station Across the Sea*

1. Open **有声书** (Audiobooks) and create a book. Under **导入剧本** (Import script), paste the scene below or open the [complete TXT example](docs/examples/station.txt) with **选择 TXT**. Click **追加到本章** to append it.
2. Give 澪 and 蓮 a voice. Choose **基础音色** to try the base voice. Right-click a character to set defaults, then override individual lines as needed.
3. Select **补齐配音** to generate missing lines, or open **录音版本** to import your own takes. Once every line has audio, choose **整章试听** to listen or **导出 WAV + SRT** to export.

```text
@pause 0.4
[旁白] 雨が上がると、海の向こうに小さな駅が現れた。
[pause 0.6]
[澪] ねえ、あの灯り、昨日も見えた？
[蓮] ううん。あそこはずっと海だったよ。
```

`[旁白]` marks narration. `@pause 0.4` sets a default gap of 0.4 seconds. The standalone `[pause 0.6]` changes the gap after the preceding line to 0.6 seconds. Use **停顿** for an expressive hesitation and **间隔** for a measured silence on the chapter timeline.

Write the script yourself or use the optional [Chinese formatting prompt](AI提示词.md) with an AI tool of your choice. Review the returned script in the editor before adding it to the chapter.

<a id="tour"></a>
## Inside the studio

### Audition a voice before committing to a chapter

Open **生成** to try a line with different delivery notes, guidance values, sampling steps, or seeds. Search history by voice or dialogue and restore the line and its settings. For batches, enable **逐行生成** and manage individual jobs in **任务队列** in the title bar.

![A Japanese line, output waveform, generation history, and sampling controls](docs/images/generation.png)

| Base model | Performance controls | LoRA compatibility |
| --- | --- | --- |
| V5 Small | Reference audio or a voice description, plus inline delivery, sound, and pause tags | Matching standard model |
| V4.1 Small / V4 Large | Reference audio and line-level delivery instructions | Matching standard or low-VRAM variant |

**音色库** stores reference recordings, isolated clips, and LoRA folders or ZIP packages. Organize voices with groups and tags, listen to multiple references, and back up individual voices. Consecutive jobs can reuse the loaded model.

### Built-in voices

Open **音色库 → 内置** to audition Sakiko Togawa (V5 Small) and Kotone Fujita (V4.1 Small). Each voice includes five reference clips. Make a copy to edit a voice.

![Built-in voices and five reference clips](docs/images/voices.png)

### Give a name the right reading

For 小鳥遊澪, add `小鳥遊 → たかなし` and `澪 → みお` in **发音词典**. Book entries take precedence over global ones. Within each scope, the longest match wins. Compare two readings using the same seed and review affected lines before saving. The script and subtitles retain the original spelling, and pinned takes stay selected.

![Book-specific pronunciation entries and a preview of the text sent to the speech model](docs/images/dictionary.png)

### Listen as you read

Open **阅读**, choose a book, then select a chapter. Click a sentence to play from there. Space pauses or resumes playback. Each book remembers your place across reading and listening. Click a blank area to choose paged or continuous reading in either horizontal or vertical text, adjust fonts, spacing, margins and colors, or toggle the chapter title and playback status. With at least one recording available, use the play button at the top of reading settings to listen. Playback skips unvoiced lines.

| Follow the active line | Open reading settings |
| --- | --- |
| [![Immersive reading with the current sentence highlighted](docs/images/reading.png)](docs/images/reading.png) | [![Vertical reading on warm paper](docs/images/preferences.png)](docs/images/preferences.png) |

### Prepare recordings for training

Use HTDemucs or HTDemucs FT to isolate vocals, or Bandit v2 to separate dialogue, music, and effects. Split by subtitles or voice activity, then use reference clips to help identify speakers. Review overlapping voices by ear.

**训练 → 数据分析** shows usable duration, clip lengths, repeated lines, and unusual speech rates. Click a histogram bar to listen to the corresponding clips. After review, you can train a LoRA, resume from a checkpoint, compare samples, and save the result to your voice library.

![Training analysis for a sample dataset with a duration histogram and suggested clips to review](docs/images/training.png)

### Backups and automation

Use **设置 → 数据管理** to back up or move your library and recordings. Back up external media and models separately. You can also minimize to the tray and enable task notifications.

The local MCP service is off by default. Authorize synthesis separately from production and file transfers for trusted clients. The [Chinese guide](使用说明.md) covers dialogue extraction, script import and chapter export.

<a id="build"></a>
## Build from source

The repository contains source code. Supply the runtime and weights separately. On Windows x64, install WebView2, Node.js 22.12+, npm, Rust with the MSVC toolchain, Visual Studio C++ Build Tools, and the Windows SDK. Run these PowerShell commands from the repository root.

To bundle the voices, copy the entire `builtin-voices/` folder from the matching portable release into the repository root. The repository includes only voice metadata and checksums.

1. Place a self-contained Python 3.10 x64 environment in `runtime/python/`, including `python.exe`, the standard library, Tk, and pip. Put `ffmpeg.exe` and `ffprobe.exe` in `runtime/ffmpeg/`.
2. Install the [Python dependencies](requirements.txt). The app manages PyTorch and torchaudio separately.

```powershell
& .\runtime\python\python.exe -m pip install --no-deps -r requirements.txt
```

3. For speaker-based clipping, place `silero.onnx`, `eres2net.onnx`, and `campplus.onnx` in `models/`. See [BUNDLED](backend/environment.py) for checksums. Skip these for full-track vocal isolation. Automatic Japanese transcription also needs Whisper small.
4. Build the frontend and the Tauri desktop application.

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop run build
cargo build --manifest-path shell/Cargo.toml --release --locked
Copy-Item -LiteralPath .\shell\target\release\voicestudio.exe -Destination '声の軌跡 0.7.1.exe'
& '.\声の軌跡 0.7.1.exe'
```

<details>
<summary>Source layout, legacy controls, and tests</summary>

- [shell](shell/) manages the Tauri 2 window, native playback, and the local service.
- [desktop](desktop/) contains the React and TypeScript interface and desktop regression tests.
- [backend](backend/) runs FastAPI, the task queue, Python inference workers, and exports.
- [web](web/) contains the legacy interface and shared styles. After editing `ui/controls.jsx`, rebuild `web/controls.js` and the [third-party notices](web/controls.NOTICE.txt).

```powershell
npm.cmd --prefix ui ci
npm.cmd --prefix ui run build
```

For portable builds targeting machines without WebView2, supply `runtime/MicrosoftEdgeWebview2Setup.exe`. See the [desktop notes](desktop/README.md) for more build and test instructions in Chinese.

</details>

## Data and licensing

Inference, audio processing, and exports run locally. Version 0.7.1 keeps the existing `data-preview/` folder or the configured data path. Close the running app and back up projects before upgrading. If you use an external AI tool to prepare scripts, check what you are sharing.

[User guide in Chinese](使用说明.md) · [Desktop notes in Chinese](desktop/README.md) · [Report an issue](https://github.com/Akira-Greyrat/Trail-of-Voices/issues)

The project uses [GNU AGPL v3](LICENSE). See the [Bandit v2 notice](vendor/bandit_v2/NOTICE) and [Apache 2.0 license](vendor/bandit_v2/LICENSE) for the adapted code. Model weights have separate terms. Use only voices, recordings, and texts you have permission to use.
