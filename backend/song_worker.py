"""Run the local PyMSS bundle in its own interpreter, one model at a time."""
import json
from pathlib import Path
import sys


def report(percent, msg):
    print(json.dumps(dict(percent=int(percent), msg=msg)), flush=True)


def main(request):
    job = json.loads(request.read_text('utf8'))
    folder = request.parent
    sys.path.insert(0, str(Path(job['root'])/'tools'))
    import numpy as np
    import soundfile as sf
    import torch
    from pymss import MSSeparator

    current = np.fromfile(folder/'input.f32', dtype='<f4').reshape(-1, 2)
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    stages = job['stages']
    outputs = {}
    for i, stage in enumerate(stages):
        status = f"{i+1}/{len(stages)} · {stage['title']} · {device.upper()}"

        def progress(done, total, message=''):
            fraction = min(1, done / total) if total else 0
            report(6 + 89 * (i + fraction) / len(stages), status)

        progress(0, 1)
        with MSSeparator(model_type=stage['type'], model_path=stage['weight'],
                         config_path=stage['config'], device=device, device_ids=[0],
                         store_dirs={}, progress_callback=progress,
                         inference_params=dict(batch_size=1, chunk_size=352800,
                             overlap_size=stage['overlap'], standardize=False,
                             normalize=False, use_amp=device=='cuda')) as separator:
            # PyMSS takes channel-first audio and returns frame-first stems.
            primary = separator.separate(current.T.copy(), pbar=False,
                                         stems=[stage['target']])[stage['target']]
        if primary.shape != current.shape or not np.isfinite(primary).all():
            raise ValueError('分轨数据异常，请检查模型与配置')
        outputs[stage['primary']] = primary
        outputs[stage['residual']] = current - primary
        current = primary

    report(96, '写入分轨')
    # Linked gain keeps complementary pairs in balance even when a peak exceeds 0 dB.
    gain = 1 / max(1., *(float(np.max(np.abs(x))) for x in outputs.values()))
    for name, audio in outputs.items():
        sf.write(str(folder/'result'/(name+'.wav')), audio * gain, 44100, subtype='PCM_24')
        step = max(1, (len(audio) + 999) // 1000)
        levels = np.maximum.reduceat(np.abs(audio).max(axis=1), np.arange(0, len(audio), step))
        (folder/'result'/(name+'.json')).write_text(json.dumps((levels * gain).tolist()), 'utf8')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
