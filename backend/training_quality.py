"""Project-local transcript checks. Suggestions never change training eligibility."""
from collections import defaultdict
from statistics import median
import re
import unicodedata

from training_projects import require

MIN_SAMPLES = 20
DEFAULT_RULES = dict(slow=0.2, fast=2.0)
# Irodori scope and event markers. Keep actual spoken text inside a scope.
MARKERS = re.compile(r'</?[a-zA-Z][\w-]*>|\[[a-zA-Z][^\[\]\n]{0,100}\]')


def character_count(text):
    plain = MARKERS.sub('', unicodedata.normalize('NFKC', text))
    return sum(c.isalnum() for c in plain)


def rules(data):
    slow, fast = data.get('slow'), data.get('fast')
    require(type(slow) in (float,int) and .05 <= slow <= .95 and
            type(fast) in (float,int) and 1.05 <= fast <= 10,
            '慢速阈值应为 0.05 至 0.95，快速阈值应为 1.05 至 10')
    return dict(slow=slow,fast=fast)


def analyze(clips, thresholds):
    """Each project holds one role. Unlabelled language means the current Japanese workflow."""
    groups = defaultdict(list)
    spans = [0]*5
    measured = 0
    for clip in clips:
        if clip['state'] in ('excluded','broken'):
            continue
        length = clip['length']
        spans[sum(length >= n for n in (1,3,6,10))] += 1
        if not 1 <= length <= 30 or not clip['text'].strip():
            continue
        count = character_count(clip['text'])
        if not count:
            continue
        groups[clip.get('language') or 'ja'].append((clip,count,count/length))
        measured += 1

    profiles = []
    pending = reviewed = 0
    for language, rows in sorted(groups.items()):
        center = median(rate for _,_,rate in rows)
        profiles.append(dict(language=language, count=len(rows), median=round(center,3)))
        for clip,count,rate in rows:
            ratio = rate/center
            flag = None
            if len(rows)>=MIN_SAMPLES:
                if ratio >= thresholds['fast']:
                    flag = 'fast'
                elif ratio <= thresholds['slow']:
                    flag = 'slow'
            checked = bool(flag and clip.get('rateReviewed'))
            if flag:
                if checked:
                    reviewed += 1
                else:
                    pending += 1
            clip['pace'] = dict(chars=count, rate=round(rate,3), median=round(center,3),
                                ratio=round(ratio,5), flag=flag, checked=checked)
    return dict(count=measured, minimum=MIN_SAMPLES, groups=profiles, thresholds=thresholds,
                pending=pending, reviewed=reviewed, spans=spans)
