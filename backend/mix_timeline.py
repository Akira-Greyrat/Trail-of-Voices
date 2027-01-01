"""Non-destructive clip layout and gain automation in mix-time seconds."""
from common import SR
from rvc import check


def validate(data, duration):
    check(isinstance(data,dict) and set(data) <= {'voice','instrumental','backing'},'混音时间轴无效')
    # Project metadata rounds duration to milliseconds. The actual file length
    # is authoritative when converting positions to samples.
    def valid(x, low, high):
        return type(x) in (float,int) and low <= x <= high

    for lane in data.values():
        check(isinstance(lane,dict) and set(lane) <= {'clips','points'},'轨道编辑无效')
        clips, points = lane.get('clips',[]), lane.get('points',[])
        check(isinstance(clips,list) and len(clips)<=512 and
              isinstance(points,list) and len(points)<=512,'每轨最多 512 个片段和 512 个包络点')
        last = 0
        for clip in clips:
            check(isinstance(clip,dict) and set(clip)=={'start','end','source'},'音频片段无效')
            a,b,s = clip['start'],clip['end'],clip['source']
            check(valid(a,last-1e-8,duration) and a>=0 and valid(b,a,duration+.001)
                  and round(b*SR)>round(a*SR) and valid(s,0,duration+.001-(b-a)),
                  '片段重叠、过短或超出歌曲范围')
            last = b
        last = -1
        for point in points:
            check(isinstance(point,dict) and set(point)=={'time','db'} and
                  valid(point['time'],0,duration+.001) and round(point['time']*SR)>last
                  and valid(point['db'],-60,12),'音量包络点无效或时间重复')
            last = round(point['time']*SR)
    return data


def edited_audio(path, lane, name, tmp, frames, offset, seek, length, encode):
    """Read only the requested window. Preserve the absolute phase of ramps on seeks."""
    import numpy as np
    import soundfile as sf
    if sf.info(str(path)).samplerate != SR:
        resampled = tmp/(name+'-44100.wav')
        if not resampled.exists():
            encode(['-i',str(path),'-ar',str(SR),'-c:a','pcm_f32le',str(resampled)])
        path = resampled
    clips = [(round(c['start']*SR),min(frames,round(c['end']*SR)),round(c['source']*SR)-offset)
             for c in lane['clips']] if 'clips' in lane else [(0,frames,-offset)]
    # A split without a move or trim must not introduce a dip at the seam.
    merged = []
    for a,b,s in clips:
        if merged and merged[-1][1]==a and abs(merged[-1][2]+a-merged[-1][0]-s)<=1:
            merged[-1] = (merged[-1][0],b,merged[-1][2])
        else:
            merged.append((a,b,s))
    points = {0:0.,frames:0.}
    for p in lane.get('points',[]):
        points[min(frames,round(p['time']*SR))] = p['db']
    times,db = zip(*sorted(points.items()))
    target = tmp/(name+'-edit.wav')
    with sf.SoundFile(path) as src, sf.SoundFile(target,'w',samplerate=SR,
            channels=src.channels,subtype='FLOAT') as dest:
        index = 0
        for first in range(seek,seek+length,SR):
            stop = min(first+SR,seek+length)
            out = np.zeros((stop-first,src.channels),dtype='float32')
            while index<len(merged) and merged[index][1]<=first:
                index += 1
            for i in range(index,len(merged)):
                a,b,s = merged[i]
                if a>=stop:
                    break
                left,right = max(a,first,a-s),min(b,stop,a+len(src)-s)
                if right<=left:
                    continue
                src.seek(s+left-a)
                samples = src.read(right-left,dtype='float32',always_2d=True)
                fade = min(round(SR*.005),(b-a)//2)
                if fade and ((a and left<a+fade) or (b<frames and right>b-fade)):
                    t = np.arange(left,right)
                    if a:
                        samples *= np.minimum(1,(t-a)/fade)[:,None]
                    if b<frames:
                        samples *= np.minimum(1,(b-1-t)/fade)[:,None]
                out[left-first:right-first] = samples
            if lane.get('points'):
                gains = np.interp(np.arange(first,stop),times,db)
                out *= np.power(10.,gains/20)[:,None]
            dest.write(out)
    return target
