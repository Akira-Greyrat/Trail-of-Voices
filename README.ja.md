<p align="center">
  <img src="docs/images/cover.png" width="100%" alt="声の軌跡 · Trail of Voices">
</p>

<p align="center">
  <a href="README.md">简体中文</a>　·　<a href="README.en.md">English</a>　·　<strong>日本語</strong>
</p>

<h1 align="center">声の軌跡 · ローカル音声制作スタジオ</h1>

<p align="center">日本語の台本に登場人物の声を割り当て、一文ずつ聴き比べながら、字幕付きのオーディオブックを作れます。</p>

<p align="center">
  <code>Windows x64</code>　<code>v0.6.7 preview</code>　<a href="LICENSE">AGPL-3.0</a>
</p>

<p align="center">
  <a href="#start">使い始める</a>　·　<a href="#script">台本を試す</a>　·　<a href="#tour">画面紹介</a>　·　<a href="#build">ビルド手順</a>
</p>

![『海の向こうの駅』の台本。登場人物ごとの台詞と再生位置、選択した一文の設定](docs/images/chapter.png)

**気になる台詞があれば、その一文だけ録り直せます。** 行頭の時刻をクリックして試聴し、「录音版本」で過去のテイクと聴き比べます。自分で収録した音声も取り込めます。章全体の試聴と WAV・SRT の書き出しには、同じ台詞の順序と無音区間が使われます。

<a id="start"></a>
## 使い始める

[Windows x64 インストーラーまたはポータブル版をダウンロード](https://github.com/Akira-Greyrat/Trail-of-Voices/releases/tag/v0.6.7-preview.1)。インストール後はスタートメニューから起動できます。アンインストールしてもプロジェクトとダウンロード済みのリソースは残ります。

**ポータブル版をお持ちの場合**は、書き込み可能なフォルダーに一式を展開し、`声の軌跡 0.6.7 预览.exe` を起動します。実行ファイルはランタイムやリソースと同じ場所に置いてください。GitHub からソースコードを取得した場合は、[ビルド手順](#build)から始めてください。

デスクトップ版の表示言語は簡体字中国語です。以下では画面と同じボタン名を使います。「首页」で、すでに利用できるモデルや実行環境を確認できます。

| やりたいこと | 開く画面 | 用意するもの |
| --- | --- | --- |
| 台本を読む・収録音声を聴く | 有声书 → 阅读 | 保存した台本。各行に録音を取り込めば音声合成モデルは不要です |
| 動画や音声から台詞を抽出する | 首页 → 分离提取 | CPU または NVIDIA CUDA 12.8 の実行環境と分離モデル 1 種類 |
| 日本語の音声を合成する | 首页 → 生成与训练 | NVIDIA CUDA、信頼できる Irodori TTS Desktop のインストール先、PyTorch、日本語用コーデック、ベースモデル 1 種類 |
| キャラクターの LoRA を学習する | 训练 → 训练环境 | V5 Small または V4.1 Small の標準版、話者 1 人分の録音と校正済みの書き起こし |

> Irodori TTS Desktop をお使いの場合は、まずインストール先を指定してください。同じ親フォルダーにある別バージョンと、以前に登録したフォルダーも検出します。生成画面には利用可能なモデルだけが表示されます。Irodori、PyTorch、合成用の重みはポータブル版に含まれません。学習用のモデルは「训练」で別に選べます。

<a id="script"></a>
## 『海の向こうの駅』を試す

1. 「有声书」で本を作成します。「导入剧本」に下の台本を貼り付けるか、「选择 TXT」で[サンプル全文](docs/examples/station.txt)を読み込み、「追加到本章」を押します。
2. 澪と蓮に声を割り当てます。まずは「基础音色」で試せます。役名を右クリックして既定の生成設定を決め、必要な台詞だけ個別に調整します。
3. 「补齐配音」で音声がない行を合成するか、「录音版本」から録音を取り込みます。全行に音声がそろったら「整章试听」で通して聴き、「导出 WAV + SRT」で書き出します。

```text
@pause 0.4
[旁白] 雨が上がると、海の向こうに小さな駅が現れた。
[pause 0.6]
[澪] ねえ、あの灯り、昨日も見えた？
[蓮] ううん。あそこはずっと海だったよ。
```

`[旁白]` は地の文です。`@pause 0.4` で台詞の間を標準で 0.4 秒に設定し、独立した行の `[pause 0.6]` で直前の台詞の後だけ 0.6 秒に変更します。ためらいなどを演技で表現したいときは「停顿」、正確な長さの無音を入れたいときは「间隔」を使います。

台本は手書きできます。小説を AI で台本に整える場合は、任意の AI ツールに[台本作成用プロンプト（中国語）](AI提示词.md)と原文を渡し、結果をエディターで確認してください。

<a id="tour"></a>
## 画面紹介

### 一文を試聴して声を決める

「生成」で演技の指示、ガイダンスの強さ、サンプリングのステップ数、シード値を調整します。履歴から台詞や声を検索して、台詞と設定をまとめて呼び戻せます。「逐行生成」で複数行を送信したら、タイトルバーの「任务队列」で進捗を確認したり、個別にキャンセルしたりできます。

![台詞の入力欄、出力波形、生成履歴、サンプリング設定](docs/images/generation.png)

| ベースモデル | 声と演技の指定 | LoRA の利用 |
| --- | --- | --- |
| V5 Small | 参照音声または文章で声を指定。台詞の中に口調・音・間のタグを挿入可能 | 対応する標準版 |
| V4.1 Small / V4 Large | 参照音声と、一文全体に対する演技の指示 | 各モデルに対応する標準版または省 VRAM 版 |

「音色库」には参照音声、抽出した音声クリップ、LoRA フォルダーや ZIP を登録できます。タグやグループで整理し、複数の参照音声を聴き比べたり、声ごとにバックアップしたりできます。連続して生成するときは読み込み済みのモデルを再利用します。

### 「小鳥遊澪」を「たかなしみお」と読ませる

「发音词典」に `小鳥遊 → たかなし` と `澪 → みお` を登録します。本ごとの辞書が共通辞書に優先し、同じ辞書内では最も長く一致する語を使います。同じシード値で読みを聴き比べ、保存前に変更の影響を受ける台詞を確認できます。台本と字幕の表記は変わらず、手動で選んだテイクも維持されます。

![本ごとの読みの登録と、かなに置き換えた試聴用テキスト](docs/images/dictionary.png)

### 音声に合わせて本文を読む

「阅读」で本を選び、次に章を選びます。文をクリックするとそこから再生し、スペースキーで一時停止・再開できます。読書と音声の再生位置は本ごとに同期して保存されます。余白をクリックすると、縦書き・横書きとページめくり・連続スクロールの切り替え、フォントや行間、余白、配色の調整、章名と再生状態の表示設定ができます。音声がある文が一つでもあれば、設定上部の「播放」で再生できます。音声のない文は自動的にスキップされます。

| 再生中の文をハイライト | 余白をクリックして設定を表示 |
| --- | --- |
| [![本文に集中できる閲覧画面](docs/images/reading.png)](docs/images/reading.png) | [![縦書きと暖色の背景](docs/images/preferences.png)](docs/images/preferences.png) |

### 録音から学習用データを作る

「分离提取」で HTDemucs または HTDemucs FT を使って人の声を抽出できます。台詞・音楽・効果音の 3 種類に分けるには Bandit v2 を使います。字幕や発話区間をもとに音声を分割し、参照音声で話者を絞り込みます。複数人の声が重なる箇所は耳で確認してください。

「训练 → 数据分析」で学習に使える時間、録音の長さの分布、重複した台詞、話速の偏りを確認できます。グラフの棒をクリックすると対象の録音を試聴できます。学習の途中再開やチェックポイントごとの聴き比べに対応し、完成した LoRA を音色庫に登録できます。

![学習データの分析画面。利用可能な時間、長さの分布、再確認が必要な録音](docs/images/training.png)

<a id="build"></a>
## ソースからビルドする

ランタイムとモデルの重みは別途用意します。Windows x64 に WebView2、Node.js 22.12 以降、npm、Rust の MSVC ツールチェーン、Visual Studio C++ Build Tools、Windows SDK をインストールしてください。以下はリポジトリ直下で PowerShell から実行します。

1. `runtime/python/` に `python.exe`、標準ライブラリ、Tk、pip を含む独立した Python 3.10 x64 環境を置きます。`ffmpeg.exe` と `ffprobe.exe` は `runtime/ffmpeg/` に置きます。
2. [Python の依存パッケージ](requirements.txt)をインストールします。PyTorch と torchaudio はアプリ側で別途設定します。

```powershell
& .\runtime\python\python.exe -m pip install --no-deps -r requirements.txt
```

3. 話者ごとに音声を切り出す場合は `models/` に `silero.onnx`、`eres2net.onnx`、`campplus.onnx` を置きます。チェックサムは [BUNDLED](backend/environment.py) を参照してください。音声トラック全体から人の声を抽出するだけなら省略できます。日本語の自動書き起こしには Whisper small が別途必要です。
4. フロントエンドと、既定で有効な Tauri プレビュー版をビルドします。

```powershell
npm.cmd --prefix desktop ci
npm.cmd --prefix desktop run build
cargo build --manifest-path shell/Cargo.toml --release --locked
Copy-Item -LiteralPath .\shell\target\release\voicestudio.exe -Destination '声の軌跡 0.6.7 预览.exe'
& '.\声の軌跡 0.6.7 预览.exe'
```

<details>
<summary>ソース構成、互換 UI、テスト</summary>

- [shell](shell/) は Tauri 2 のウィンドウ、ネイティブ音声再生、ローカルサービスの起動と停止を担当します。
- [desktop](desktop/) には React と TypeScript の UI とデスクトップ版の回帰テストがあります。
- [backend](backend/) には FastAPI、タスクキュー、Python 推論プロセス、書き出し処理があります。
- [web](web/) には互換 UI と共通のスタイルがあります。`ui/controls.jsx` の変更後は次のコマンドで `web/controls.js` と[サードパーティーライセンス一覧](web/controls.NOTICE.txt)を更新します。

```powershell
npm.cmd --prefix ui ci
npm.cmd --prefix ui run build
```

WebView2 がない PC 向けのポータブル版には `runtime/MicrosoftEdgeWebview2Setup.exe` を用意してください。ビルドとテストの詳細は[デスクトップ版の説明（中国語）](desktop/README.md)を参照してください。

</details>

## データとライセンス

推論、音声処理、書き出しはローカルで実行します。プロジェクトと設定の既定の保存先はプレビュー版が `data-preview/`、安定版が `data/` です。更新前にアプリを終了し、プロジェクトをバックアップしてください。外部 AI に台本の作成を依頼する場合は、送信する内容を事前に確認してください。

[操作ガイド（中国語）](使用说明.md) · [デスクトップ版の説明（中国語）](desktop/README.md) · [問題を報告](https://github.com/Akira-Greyrat/Trail-of-Voices/issues)

本プロジェクトのライセンスは [GNU AGPL v3](LICENSE) です。Bandit v2 の改変コードについては [NOTICE](vendor/bandit_v2/NOTICE) と [Apache 2.0 ライセンス](vendor/bandit_v2/LICENSE) を参照してください。モデルの重みにはそれぞれの利用条件が適用されます。録音、声、文章は利用許諾の範囲内でお使いください。
