"""Run only in the configured local Whisper environment."""
import json
from pathlib import Path
import sys

from common import ASR, save


def transcribe(source, output, language):
    import numpy as np
    import torch
    import whisper

    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = whisper.load_model(str(ASR), device=device)
    audio = whisper.load_audio(str(source))
    print(json.dumps(dict(percent=25, msg='正在识别人声并对齐时间轴')), flush=True)
    with torch.inference_mode():
        result = model.transcribe(audio, language=None if language == 'auto' else language,
                                  word_timestamps=True, hallucination_silence_threshold=2.0,
                                  fp16=device == 'cuda', temperature=0,
                                  condition_on_previous_text=False, verbose=None)
    lines = []
    for row in result['segments']:
        text = row['text'].strip()
        start = max(0, row['start'])
        end = min(len(audio)/16000, row['end'])
        if text and end-start >= .1 and np.max(np.abs(audio[int(start*16000):int(end*16000)])) > .001:
            lines.append(dict(text=text, start=start, end=end))
    save(output, lines)


if __name__ == '__main__':
    transcribe(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
