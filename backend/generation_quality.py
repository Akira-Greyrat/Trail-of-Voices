"""Read-only, CPU-only checks for a finished generation. No model loading."""
import wave
import numpy as np


def median_pitch(signal, rate):
    # At most 96 short voiced frames. Keep pitch informational, not a speaker ID.
    stride = max(1, rate // 8000)
    samples = signal[::stride]
    sr = rate / stride
    window = int(sr * .05)
    if len(samples) < window:
        return None
    pitches = []
    for start in np.linspace(0, len(samples)-window, min(96, len(samples)//window), dtype=int):
        frame = samples[start:start+window]
        frame = frame - frame.mean()
        power = np.dot(frame, frame)
        if power < window * .0001:
            continue
        corr = np.correlate(frame, frame, 'full')[window-1:] / power
        lo, hi = int(sr/450), int(sr/65)
        peaks = np.where((corr[lo:hi] > corr[lo-1:hi-1]) & (corr[lo:hi] >= corr[lo+1:hi+1]))[0]+lo
        if peaks.size:
            lag = peaks[corr[peaks].argmax()]
            if corr[lag] > .5:
                pitches.append(sr/lag)
    return round(float(np.median(pitches))) if len(pitches)>=4 else None


def analyze(path):
    with wave.open(str(path),'rb') as stream:
        rate = stream.getframerate()
        if stream.getsampwidth()!=2 or stream.getnchannels()!=1 or rate<8000:
            raise ValueError('需要单声道 PCM16')
        data = np.frombuffer(stream.readframes(stream.getnframes()), dtype='<i2').astype(np.float32)/32768
    if not data.size:
        return dict(issues=['未检测到有效声音'])
    block = rate//50
    rms = np.sqrt(np.mean(np.pad(data**2, (0, -len(data)%block)).reshape(-1, block), axis=1))
    active = rms > max(.001, np.percentile(rms, 95)*.035)
    positions = np.flatnonzero(active)
    if not positions.size:
        return dict(issues=['未检测到有效声音'])
    level = round(float(10*np.log10(np.mean(rms[active]**2))),1)
    issues = []
    saturated = np.abs(data) >= .9999
    if np.any(saturated[:-2] & saturated[1:-1] & saturated[2:]):
        issues.append('疑似削波')
    if level < -36:
        issues.append('音量偏低')
    if positions[0] >= 40:
        issues.append('开头静音较长')
    if len(active)-positions[-1]-1 >= 60:
        issues.append('结尾静音较长')
    if positions.size>1 and np.diff(positions).max() > 80:
        issues.append('句中停顿较长')
    if len(data)>rate//4 and np.abs(data[-int(.008*rate):]).mean() > .05:
        issues.append('请复听尾音')
    return dict(level=level, pitch=median_pitch(data,rate), issues=issues)
