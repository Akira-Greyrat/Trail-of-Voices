"""Read-only inventory of the desktop application's known storage locations."""
from collections import Counter
from hashlib import sha256
import os
from pathlib import Path
import stat
import threading

from fastapi import HTTPException

from common import DATA, ROOT, load
import environment as env
import preferences
import tts_env


def is_link(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def project_detail(name):
    if name == '导出':
        return '导出素材'
    return {'.npy': '分析缓存', '.wav': '音频'}.get(Path(name).suffix.lower(), '记录与标注')


class Inventory:
    def __init__(self):
        self.rows = []
        self.locations = {}
        self.files = set()
        self.skipped = 0

    def add(self, path, group, label, shared=False, detail=None):
        """Keep one entry for each path, even when configurations overlap."""
        if not path:
            return
        path = Path(path)
        if path.is_absolute() and path != path.parent:
            key = os.path.normcase(os.path.normpath(str(path)))
            self.locations.setdefault(key, (path, group, label, shared, detail))

    def measure_location(self, key, path, group, label, shared, detail):
        try:
            info = path.lstat()
        except FileNotFoundError:
            return
        except OSError:
            self.skipped += 1
            return
        if is_link(info):
            self.skipped += 1
            return
        parts = Counter()
        count = total = 0

        def measure(name, meta, part):
            nonlocal total, count
            if is_link(meta):
                self.skipped += 1
                return
            if stat.S_ISDIR(meta.st_mode):
                try:
                    with os.scandir(name) as children:
                        for entry in children:
                            if os.path.normcase(entry.path) in self.locations:
                                continue
                            try:
                                measure(entry.path, entry.stat(follow_symlinks=False),
                                        part or (detail(entry.name) if detail else None))
                            except OSError:
                                self.skipped += 1
                except OSError:
                    self.skipped += 1
            elif stat.S_ISREG(meta.st_mode):
                # Windows DirEntry omits file IDs. Check large weights and clips
                # without opening every small file in the Python distributions.
                if not meta.st_ino and meta.st_size >= 1024**2:
                    meta = os.stat(name, follow_symlinks=False)
                if meta.st_ino:
                    identity = (meta.st_dev, meta.st_ino)
                    if identity in self.files:
                        return
                    self.files.add(identity)
                total += meta.st_size
                count += 1
                if part:
                    parts[part] += meta.st_size

        measure(str(path), info, None)
        if count:
            self.rows.append(dict(id=sha256(key.encode('utf8')).hexdigest(), path=str(path),
                                  group=group, label=label, bytes=total, files=count,
                                  shared=shared, parts=dict(parts.most_common())))

    def records(self, folder, metadata, field, group, details):
        for source in folder.glob('*/' + metadata):
            try:
                title = load(source).get(field) or source.parent.name
            except (OSError, ValueError, AttributeError):
                title = source.parent.name
            self.add(source.parent, group, str(title), detail=lambda k: details.get(k, '记录与其他'))
        self.add(folder, group, '其他文件')

    def profile(self):
        for job in preferences.find_jobs():
            try:
                title = load(job/'request.json').get('name') or job.name
            except (OSError, ValueError, AttributeError):
                title = job.name
            self.add(job, '分离项目', str(title), detail=project_detail)
        for folder, group in [('books', '有声书'), ('archived-books', '已删除的有声书项目')]:
            self.records(DATA/folder, 'book.json', 'title', group,
                         {'audio': '录音版本', 'exports': '章节合成', 'excerpts': '选段试听'})
        self.records(DATA/'ebooks', 'index.json', 'title', '阅读与词典',
                     {'images': '封面与插图', 'chapters': '电子书正文'})
        self.records(DATA/'training', 'project.json', 'name', '训练',
                     {'clips': '训练素材', 'runs': '训练结果', 'analysis.sqlite3': '分析缓存', 'cache': '分析缓存'})
        for name, group, label in [
            ('projects', '分离项目', '其他项目文件'),
            ('generations', '音色与生成', '生成历史'),
            ('voices', '音色与生成', '音色库与 LoRA'),
            ('archived-voices', '音色与生成', '已归档音色'),
            ('speech-profiles.json', '音色与生成', '音色参数'),
            ('reader-speech', '阅读与词典', '选词配音缓存'),
            ('reader.json', '阅读与词典', '阅读设置'),
            ('reader-shortcuts.json', '阅读与词典', '阅读快捷键'),
            ('reading-dictionary', '阅读与词典', '日中词库与下载包'),
            ('pronunciation.json', '阅读与词典', '自定义读音'),
            ('词典导出', '阅读与词典', '词典导出'),
            ('diagnostics', '日志与配置', '诊断包'),
            ('server.log', '日志与配置', '服务日志'),
            ('tasks.sqlite3', '日志与配置', '任务队列'),
            ('projects.sqlite3', '日志与配置', '项目索引'),
        ]:
            self.add(DATA/name, group, label)
        self.add(DATA, '日志与配置', '偏好设置与其他数据')

    def resources(self):
        cfg = env.prefs()
        assets = env.base()
        speech = Path(cfg.get('ttsFolder', ROOT/'resources/tts'))
        models = '模型与环境'
        for key, (cache, *_) in env.MODEL.items():
            label = env.SEPARATORS.get(key, 'Whisper small')
            for file in (assets/cache.name, assets/'models'/cache.name, ROOT/'models'/cache.name, cache):
                self.add(file, models, label, shared=not file.is_relative_to(ROOT) and file == cache)
        for tag in env.CHECKS:
            base = env.engine(tag)
            if base:
                # Imported environments may be shared with unrelated tools.
                for package in ('torch', 'torchaudio', 'torchgen', 'functorch'):
                    self.add(base/package, models, tag + ' · ' + package,
                             not base.is_relative_to(ROOT) and not base.is_relative_to(assets))
        primary = tts_env.inspect()
        runtimes = tts_env.runtimes(primary)
        for root in cfg.get('ttsRuntimes', {}).values():
            try:
                version = tts_env.runtime(Path(root))[0]
                if version not in runtimes:
                    runtimes[version] = tts_env.inspect_runtime(Path(root), cfg)
            except (ValueError, OSError):
                continue
        for version, state in runtimes.items():
            name = 'Irodori ' + version
            root = state['root']
            for key, asset in state['paths'].items():
                if not asset:
                    continue
                if key == 'torch':
                    for package in ('torch', 'torchaudio', 'torchgen', 'functorch'):
                        self.add(asset/package, models, name + ' · ' + package,
                                 asset.is_relative_to(root) and not asset.is_relative_to(ROOT))
                    continue
                base = asset.parent.parent if key.endswith('-int8') else asset.parent
                for file, *_ in tts_env.files(key):
                    location = (base/file).resolve()
                    self.add(location, models, tts_env.repository(key) + ' · ' + Path(file).name,
                             shared=not location.is_relative_to(ROOT) and not location.is_relative_to(speech))
            self.add(state['python'].parent, models, name + ' · Python', True)
            self.add(state['script'].parent, models, name + ' · 推理和训练程序', True)
        for base in (speech, assets):
            self.add(base/'wheels', models, '计算环境安装包')
        for tag in ('pytorch-v5', 'pytorch-v4.1', 'pytorch'):
            self.add(speech/tag, models, tag + ' · 依赖')
        for key in tts_env.PINS:
            repo = tts_env.repository(key)
            self.add(speech/'huggingface/hub'/('models--Aratako--'+repo), models, repo)
            self.add(speech/repo, models, repo)
        for tag in env.CHECKS:
            self.add(assets/tag, models, '分离环境 · ' + tag)
            for folder in assets.glob(tag + '-*'):
                if (folder/'torch').is_dir():
                    self.add(folder, models, '分离环境 · ' + tag)
        for cache, *_ in env.MODEL.values():
            self.add(assets/(cache.name+'.part'), models, '未完成下载 · ' + cache.name)
        self.add(ROOT/'runtime/engines', models, '内置计算环境')
        self.add(ROOT/'models', models, '声纹与语音检测模型')
        self.add(ROOT/'resources', models, '其他资源与下载缓存')

    def program(self):
        if os.getenv('LOCALAPPDATA'):
            self.add(Path(os.environ['LOCALAPPDATA'])/'local.audiobook.voicestudio'/'EBWebView',
                     '程序与运行库', 'WebView2 本地数据')
        self.add(ROOT/'builtin-voices', '音色与生成', '内置音色与 LoRA')
        for name, label in [('runtime/python', 'Python'), ('runtime/ffmpeg', 'FFmpeg'),
                            ('runtime', '其他运行组件'), ('vendor', 'Python 依赖'),
                            ('backend', '本地服务'), ('web', '共享界面'), ('desktop/dist-070', '预览版界面')]:
            self.add(ROOT/name, '程序与运行库', label)
        for item in ROOT.iterdir():
            if item.name.startswith('声の軌跡') and item.suffix == '.exe' and '0.7.0' not in item.name:
                self.add(item, '便携包与其他版本', item.name)
            elif item.suffix.lower() in ('.dll', '.exe', '.md', '.txt') or item.name == 'LICENSE':
                self.add(item, '程序与运行库', item.name)
            elif item.name.startswith('声の軌跡') and item.suffix == '.zip':
                self.add(item, '便携包与其他版本', item.name)
        if DATA != ROOT/'data-preview':
            self.add(ROOT/'data-preview', '便携包与其他版本', '默认预览数据')
        if DATA != ROOT/'data':
            self.add(ROOT/'data', '便携包与其他版本', '正式版数据')
        for folder in (ROOT/'desktop').glob('dist*'):
            self.add(folder, '便携包与其他版本', folder.name)
        # These directories only exist alongside a developer checkout.
        if (ROOT/'desktop/package.json').is_file():
            for name in ('desktop/node_modules', 'desktop', 'shell/target', 'shell', 'work', 'tests', 'docs', 'ui'):
                self.add(ROOT/name, '开发与测试', name)

    def report(self):
        self.resources()
        self.profile()
        self.program()
        for key, location in self.locations.items():
            self.measure_location(key, *location)
        return dict(rows=sorted(self.rows, key=lambda row: -row['bytes']), skipped=self.skipped)


def install(app):
    lock = threading.Lock()
    locations = {}

    @app.get('/api/storage/overview')
    def overview():
        with lock:
            report = Inventory().report()
            locations.clear()
            locations.update((r['id'], Path(r['path'])) for r in report['rows'])
            return report

    @app.post('/api/storage/open')
    def open_item(req: dict):
        with lock:
            item = locations.get(str(req.get('id')))
        if item is None or not item.exists():
            raise HTTPException(404, '位置已变更，请重新扫描。')
        try:
            folder = item if item.is_dir() else item.parent
            os.startfile(str(folder))
        except OSError as exc:
            raise HTTPException(400, '无法打开目录，请检查访问权限。') from exc
        return {}
