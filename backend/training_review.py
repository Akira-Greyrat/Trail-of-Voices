"""Non-destructive review of mono training copies. Never modify source WAVs."""
import math
import re
import time
import wave
from functools import lru_cache

import training_quality as quality
from training_cache import features
from common import SR, load, save
from training_projects import directory, mutation, require


def audio_path(folder, clip):
    require(isinstance(clip, str) and re.fullmatch('[a-f0-9]{64}', clip), '素材编号无效')
    path = folder/'clips'/(clip+'.wav')
    require(path.resolve() == path, '素材路径无效')
    return path


@lru_cache(maxsize=8192)
def measure(path, modified, size, start, end):
    import numpy as np
    count = clipped = peak = 0
    energy = 0.
    frame_levels = []
    with wave.open(str(path)) as fp:
        if fp.getparams()[:3] != (1, 2, SR):
            raise ValueError('格式错误')
        first = round(start*SR)
        last = round(end*SR)
        if abs(last-fp.getnframes()) <= 3:
            last = fp.getnframes()
        if not 0 <= first < last <= fp.getnframes():
            raise ValueError('时长异常')
        fp.setpos(first)
        while count < last-first:
            data = fp.readframes(min(SR, last-first-count))
            if not data:
                raise ValueError('录音不完整')
            x = np.abs(np.frombuffer(data, '<i2').astype(np.float64))
            count += x.size
            peak = max(peak, x.max())
            clipped += int((x >= 32760).sum())
            squares = x*x
            energy += float(squares.sum())
            # 20 ms RMS, including the final partial frame without zero padding.
            frame = SR // 50
            powers = np.add.reduceat(squares, np.arange(0, x.size, frame))
            if x.size % frame:
                powers[-1] *= frame / (x.size % frame)
            frame_levels.extend(10*np.log10(np.maximum(powers/(frame*32768**2), 1e-12)))
    rms = 20*math.log10(max(1.e-6, math.sqrt(energy/count)/32768))
    levels = np.asarray(frame_levels)
    return (round(rms, 1), round(100*clipped/count, 3), int(peak),
            round(100*float(np.mean(levels < -50)), 1), round(float(np.percentile(levels, 10)), 1))


def describe(folder, item, cache=None):
    start = item.get('trimStart', 0)
    end = item.get('trimEnd', item['seconds'])
    length = round(end-start, 4)
    problems = []
    error = ''
    rms = clipping = silence = floor = None
    path = audio_path(folder, item['id'])
    try:
        stat = path.stat()
        stamp = [stat.st_mtime_ns, stat.st_size, start, end]
        metrics = cache.read('levels1', item['id'], stamp) if cache else None
        if not (isinstance(metrics, list) and len(metrics) == 5 and
                all(isinstance(n, (float, int)) and math.isfinite(n) for n in metrics)):
            metrics = measure(path, *stamp)
            if cache:
                cache.write('levels1', item['id'], stamp, metrics)
        rms, clipping, peak, silence, floor = metrics
        if peak == 0:
            error = '选区静音'
        if length < 1:
            problems.append('过短')
        if length > 15:
            problems.append('过长')
        if rms < -40:
            problems.append('音量偏低')
        if clipping >= .1:
            problems.append('疑似削波')
    except (OSError, EOFError, wave.Error, ValueError):
        error = '文件缺失或损坏'
    needs_check = bool(problems or item.get('machine')) and not item.get('verified')
    state = ('excluded' if item.get('excluded') else 'broken' if error else
             'missing' if not item['text'].strip() else 'review' if needs_check else 'ready')
    return dict(item, trimStart=start, trimEnd=end, length=length, revision=item.get('revision', 0),
                silence=silence, floorDb=floor, problems=problems, fault=error, rms=rms, clipping=clipping, state=state)


def review(record):
    folder = directory(record['id'])
    with features(folder) as cache:
        clips = [describe(folder, item, cache) for item in record['clips']]
    stats = quality.analyze(clips,record.get('paceRules',quality.DEFAULT_RULES))
    return dict(record, clips=clips, quality=stats)


def set_rules(key,data):
    thresholds = quality.rules(data)
    with mutation:
        folder = directory(key)
        record = load(folder/'project.json')
        record['paceRules'] = thresholds
        publish(folder,record)
    return review(record)


def publish(folder, record):
    record['updated'] = max(record.get('updated', 0)+1, time.time_ns()//1000000)
    save(folder/'project.json', record)


def edit(key, clip, data):
    with mutation:
        folder = directory(key)
        record = load(folder/'project.json')
        item = next((c for c in record['clips'] if c['id'] == clip), None)
        require(item, '找不到录音')
        require(data.get('revision') == item.get('revision', 0), '录音已更新，请重新打开后编辑')
        text = data.get('text')
        require(isinstance(text, str) and '\0' not in text, '请检查台词')
        start, end = data.get('trimStart'), data.get('trimEnd')
        require(all(type(n) in (float, int) and math.isfinite(n) for n in (start, end))
                and 0 <= start < end <= item['seconds'] and
                round(end-start, 4) >= min(.1, item['seconds']), '切点超出原录音范围或选区不足 0.1 秒')
        require(type(data.get('excluded')) is bool and type(data.get('verified')) is bool, '请检查复核状态')
        modified = (item['text'] != text.strip() or start != item.get('trimStart',0)
                    or end != item.get('trimEnd', item['seconds']))
        if item.get('suggestion') == text.strip() and item['text'] != text.strip():
            item['machine'] = text.strip()
        if modified or data.get('dismissSuggestion') is True or data.get('reviewPace') is True:
            item.pop('suggestion',None)
        if modified:
            item.pop('rateReviewed',None)
        if data.get('reviewPace') is True and data['verified'] and text.strip():
            item['rateReviewed'] = True
        item.update(text=text.strip(), trimStart=start, trimEnd=end, excluded=data['excluded'],
                    verified=data['verified'] and bool(text.strip()), revision=data['revision']+1)
        checked = describe(folder, item)
        require(item['excluded'] or not checked['fault'], checked['fault']+'，请调整选区或排除本条')
        publish(folder, record)
    return review(record)


def batch(key, data):
    """Validate the complete selection before publishing a single project revision."""
    action, items = data.get('action'), data.get('clips')
    require(action in ('confirm', 'exclude', 'restore'), '请选择批量操作')
    require(isinstance(items, list) and items, '请选择录音')
    with mutation:
        folder = directory(key)
        record = load(folder/'project.json')
        stale = '素材已更新，请重新选择后再操作'
        require(record['updated'] == data.get('updated'), stale)
        selected = set()
        by_id = {c['id']: c for c in record['clips']}
        for item in items:
            require(isinstance(item, dict) and isinstance(item.get('id'), str), '无效的录音编号')
            cid = item['id']
            require(cid in by_id and cid not in selected, '录音不存在或重复')
            require(type(item.get('revision')) is int and
                    item['revision'] == by_id[cid].get('revision', 0), stale)
            selected.add(cid)
        before = review(record)
        changes = 0
        for c in before['clips']:
            if c['id'] not in selected:
                continue
            item = by_id[c['id']]
            if action == 'confirm':
                pace = c.get('pace') or {}
                pending = pace.get('flag') and not pace.get('checked')
                if c['state'] not in ('review', 'ready') or (c.get('verified') and not pending):
                    continue
                item['verified'] = True
                if pending:
                    item['rateReviewed'] = True
            else:
                excluded = action == 'exclude'
                if bool(item.get('excluded')) == excluded:
                    continue
                item['excluded'] = excluded
            item['revision'] = c['revision']+1
            changes += 1
        if changes:
            publish(folder, record)
        return dict(project=review(record) if changes else before, changed=changes,
                    skipped=len(items)-changes)
