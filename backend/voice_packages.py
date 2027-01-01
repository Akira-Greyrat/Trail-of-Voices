"""Inspect local voice bundles without unpacking an archive or loading model code."""
import json
import os
import re
import shutil
import zipfile
from contextlib import contextmanager
from pathlib import Path

from fastapi import HTTPException

WEIGHT = 'adapter_model.safetensors'
FILES = (WEIGHT, 'adapter_config.json', 'voice.json', 'irodori_lora_metadata.json',
         'config.json', 'base_model.json')
MANIFEST = 'trail-voice.json'
EMBEDDING = 'voice.speaker.safetensors'


def validate_embedding(path):
    """Check the V5 tensor header and payload without loading Torch."""
    import struct
    with path.open('rb') as f:
        size = int.from_bytes(f.read(8),'little')
        require(0 < size <= 65536, '说话人嵌入文件头无效')
        header = json.loads(f.read(size))
        require(isinstance(header,dict) and set(header)-{'__metadata__'} == {'speaker_embedding'},
                '请选择 V5 说话人嵌入权重')
        tensor = header['speaker_embedding']
        require(isinstance(tensor,dict), '说话人嵌入格式无效')
        shape = tensor.get('shape')
        require(isinstance(shape,list) and len(shape)==2 and type(shape[0]) is int and
                0 < shape[0] <= 256 and shape[1]==768 and tensor.get('dtype')=='F32',
                '需要 V5 Small 的 768 维 FP32 说话人嵌入')
        length = shape[0]*768*4
        require(tensor.get('data_offsets')==[0,length] and path.stat().st_size==8+size+length,
                '说话人嵌入文件不完整')
        data = f.read(length)
        require(all(bits & 0x7f800000 != 0x7f800000 for bits, in struct.iter_unpack('<I',data))
                and any(data), '说话人嵌入包含无效数值')


def require(ok, detail):
    if not ok:
        raise HTTPException(400, detail)


def labels(values):
    require(isinstance(values, list) and all(isinstance(s, str) and 0 < len(s.strip()) <= 32 for s in values),
            '标签或分组名称应为 1 至 32 个字')
    result = list(dict.fromkeys(s.strip() for s in values))
    require(len(result) <= 64, '单个音色最多可用 64 个标签或分组')
    return result


def sample_file(index):
    require(type(index) is int and 0 <= index < 100, '参考录音编号无效')
    return f'sample-{index}.wav' if index else 'sample.wav'


def validate_weights(folder):
    with (folder/WEIGHT).open('rb') as f:
        size = int.from_bytes(f.read(8),'little')
        require(0<size<16_000_000 and isinstance(json.loads(f.read(size)),dict), '权重格式不正确')


def voice_files(item):
    if item['kind']=='embedding':
        return [EMBEDDING]
    return [sample_file(i) for i in range(1+len(item.get('extraSamples', [])))] + [
        'adapter/'+name for name in FILES]


def local_files(source):
    for parent, dirs, files in os.walk(source):
        root = Path(parent)
        dirs[:] = [d for d in dirs if len(root.relative_to(source).parts) < 6
                   and not (root/d).is_symlink() and not getattr((root/d).lstat(),'st_file_attributes',0) & 1024]
        for name in files:
            if name in (*FILES, MANIFEST, 'manifest.json', 'project.json') or name.lower().endswith('.wav'):
                p = root/name
                if not p.is_symlink():
                    yield p.relative_to(source).as_posix()


@contextmanager
def package(source):
    require(source.is_absolute() and source.exists(), '找不到音色来源')
    archive = None
    try:
        if source.is_file() and source.name.lower().endswith('.speaker.safetensors'):
            validate_embedding(source)
            bundle = Bundle(source.parent, {source.name}, None)
            bundle.meta = dict(kind='embedding',name=source.name[:-len('.speaker.safetensors')])
            bundle.embedding = source.name
            yield bundle
            return
        if source.is_file():
            archive = zipfile.ZipFile(source)
            files = archive.namelist()
        else:
            files = local_files(source)
        entries = set()
        for path in files:
            require(len(entries) < 20000, '音色包文件数量过多，请选择具体的音色目录')
            if path.endswith('/'):
                continue
            require(not any(part in ('', '.', '..') for part in path.split('/'))
                    and '\\' not in path and ':' not in path and path not in entries,
                    '音色包含有无效或重复的文件路径')
            entries.add(path)
        yield Bundle(source, entries, archive)
    except (zipfile.BadZipFile, RuntimeError, ValueError, OSError, EOFError) as exc:
        raise HTTPException(400, '无法读取音色包，请检查文件格式、完整性和读取权限') from exc
    finally:
        if archive:
            archive.close()


def model_id(value):
    match = re.search(r'(v\d+(?:\.\d+)?)-(small|large)(?:$|[-_/])', str(value), re.I)
    return match[0].rstrip('-_/').lower() if match else ''


class Bundle:
    def __init__(self, source, entries, archive):
        self.source, self.entries, self.archive = source, entries, archive
        self.meta = self.read(MANIFEST)
        if self.meta:
            require(self.meta.get('format') == 1 and self.meta.get('kind') in ('audio','lora','embedding'), '不支持的备份格式')
        self.embedding = EMBEDDING

    def size(self, path):
        return self.archive.getinfo(path).file_size if self.archive else (self.source/path).stat().st_size

    def open(self, path):
        return self.archive.open(path) if self.archive else (self.source/path).open('rb')

    def read(self, path):
        if path not in self.entries:
            return {}
        require(self.size(path) <= 2_000_000, '音色包中的配置文件过大')
        with self.open(path) as f:
            result = json.load(f)
        require(isinstance(result, dict), '无法识别音色包中的配置')
        return result

    def copy(self, path, target):
        require(path in self.entries, '音色包内容已变化，请重新选择')
        cap = 2_000_000_000 if path.endswith(WEIGHT) else 64_000_000 if path.lower().endswith('.wav') else 2_000_000
        require(0 < self.size(path) <= cap, '音色文件为空或过大')
        with self.open(path) as src, target.open('xb') as out:
            shutil.copyfileobj(src, out)

    def inspect(self):
        m = self.meta
        if m.get('kind')=='embedding':
            require(self.embedding in self.entries, '缺少说话人嵌入权重')
            return dict(kind='embedding', base='v5-small', choices=[], referenceText='',
                        name=str(m.get('name',''))[:90], note=str(m.get('note',''))[:300],
                        tags=labels(m.get('tags',[])), groups=labels(m.get('groups',[])))
        audio = m.get('kind') == 'audio'
        folders = sorted([p[:-len(WEIGHT)] for p in self.entries if p.split('/')[-1] == WEIGHT])
        require(audio or folders, '没有找到 adapter_model.safetensors，请选择 LoRA ZIP、目录或音色备份')
        require(len(folders) <= 100, '权重过多，请选择更具体的音色目录')
        if audio:
            require('sample.wav' in self.entries and not folders, '音色备份缺少参考音频或类型不符')
        choices = []
        for root in folders:
            parent = root.rstrip('/').rpartition('/')[0]
            parent = parent + '/' if parent else ''
            config = self.read(root+'adapter_config.json')
            base = self.read(root+'base_model.json')
            voice = self.read(root+'voice.json')
            record = voice.get('base') or {}
            ident = record.get('id') if isinstance(record,dict) else record
            known = (model_id(base.get('repo_id')) or model_id(base.get('repo'))
                     or model_id(ident) or model_id(m.get('base')))
            if not known:
                init = self.read(root+'irodori_lora_metadata.json').get('base_init')
                if isinstance(init, dict):
                    # Older packs only record the training machine's checkpoint path.
                    known = model_id(str(init.get('checkpoint_path', '')).replace('\\', '/'))
            model = self.read(root+'config.json').get('model') or {}
            if not model and isinstance(record,dict):
                model = record.get('architecture')
            if not known and isinstance(model,dict) and model.get('model_dim') == 1280 and model.get('num_layers') == 12:
                # The two Small architectures share width and depth. Only v5 has the prefix encoder.
                if model.get('prefix_dim') == 768 and model.get('prefix_layers') == 8:
                    known = 'v5-small'
                elif model.get('duration_caption_fusion') and 'prefix_dim' not in model:
                    known = 'v4.1-small'
            project = self.read(parent+'project.json') or self.read(root+'project.json')
            name = m.get('name') or voice.get('name') or project.get('character') or self.source.stem
            refs = []
            prefixes = list(dict.fromkeys((root, parent, '')))
            for prefix in prefixes:
                manifest = self.read(prefix+'reference/manifest.json').get('references', [])
                texts = {r.get('audio_path'):str(r.get('text',''))[:1000] for r in manifest
                         if isinstance(r,dict) and isinstance(r.get('audio_path'),str)} if isinstance(manifest,list) else {}
                for p in sorted(self.entries):
                    if p.startswith(prefix+'reference/') and p.lower().endswith('.wav'):
                        refs.append(dict(path=p, text=texts.get(p.split('/')[-1],'')))
                if refs:
                    break
            if not refs:
                refs = [dict(path=p, text=str(m.get('referenceText',''))[:1000]) for p in sorted(self.entries)
                        if p.lower().endswith('.wav') and (p=='sample.wav' or p.startswith(root+'samples/')
                        or p.startswith(parent+'samples/'+root.strip('/').split('/')[-1]+'_lora/'))]
            if m.get('kind') == 'lora' and 'sample.wav' in self.entries:
                extra = m.get('extraSamples', [])
                require(isinstance(extra,list) and len(extra) < 100 and all(isinstance(e,dict) for e in extra),
                        '参考音频清单无效')
                refs = [dict(path='sample.wav', text=str(m.get('referenceText',''))[:1000],
                             name=str(m.get('sampleName') or 'sample.wav')[:128])]
                for i, entry in enumerate(extra, 1):
                    path = sample_file(i)
                    require(path in self.entries, '备份缺少参考音频')
                    refs.append(dict(path=path, text=str(entry.get('text',''))[:1000],
                                     name=str(entry.get('name') or path)[:128]))
            require(len(refs) <= 100, '单个音色最多支持 100 段参考音频')
            for ref in refs:
                ref.setdefault('name',ref['path'].split('/')[-1][:128])
            choices.append(dict(folder=root, name=str(name)[:90], base=known, size=self.size(root+WEIGHT),
                                references=refs, valid=config.get('peft_type') == 'LORA'))
        return dict(kind='audio' if audio else 'lora', choices=choices, name=str(m.get('name',''))[:90],
                    note=str(m.get('note',''))[:300],tags=labels(m.get('tags',[])),groups=labels(m.get('groups',[])),
                    referenceText=str(m.get('referenceText',''))[:1000])

    def extract(self, folder, req, convert):
        info = self.inspect()
        if info['kind']=='embedding':
            self.copy(self.embedding, folder/EMBEDDING)
            validate_embedding(folder/EMBEDDING)
            return info
        if info['kind']=='audio':
            self.copy('sample.wav', folder/'reference.wav')
            return info
        choices = info['choices']
        sub = req.get('folder')
        if sub is None:
            usable = [c for c in choices if c['valid'] and c['base'] in ('v5-small','v4.1-small','v4-large')]
            require(len(choices)==1 or len(usable)==1, '音色包含多套权重，请先选择一个版本')
            sub = (usable or choices)[0]['folder']
        selected = next((c for c in choices if c['folder']==sub), None)
        require(selected and selected['valid'], '请检查所选权重及 adapter_config.json')
        dest = folder/'adapter'
        dest.mkdir()
        for name in FILES:
            if sub+name in self.entries:
                self.copy(sub+name, dest/name)
        validate_weights(dest)
        refs = selected['references']
        if req.get('reference'):
            require(any(r['path']==req['reference'] for r in refs),'请重新选择参考音频')
        if refs:
            info.update(referenceText=refs[0]['text'], sampleName=refs[0]['name'], extraSamples=[])
            require(sum(self.size(r['path']) for r in refs) <= 512_000_000, '参考录音总大小超过 512 MB')
            for i, entry in enumerate(refs):
                source = folder/'reference.wav'
                self.copy(entry['path'],source)
                duration = convert(source,folder/sample_file(i))
                source.unlink()
                if i:
                    info['extraSamples'].append(dict(name=entry['name'],text=entry['text'],duration=duration))
                else:
                    info['duration'] = duration
        info.update(name=selected['name'],base=selected['base'])
        return info


def backup(folder, item, dest, name):
    require(dest.is_absolute() and dest.is_dir(), '请选择备份目录')
    path = dest/name
    with path.open('xb') as fp:
        try:
            with zipfile.ZipFile(fp, 'w') as archive:
                keys = ('name','kind','base','note','tags','groups','referenceText','sampleName','extraSamples')
                archive.writestr(MANIFEST, json.dumps(dict(format=1, **{k:item[k] for k in keys if k in item}), ensure_ascii=False))
                for rel in voice_files(item):
                    if (folder/rel).is_file():
                        archive.write(folder/rel,rel)
        except Exception:
            fp.close()
            path.unlink(missing_ok=True)
            raise
    return path
