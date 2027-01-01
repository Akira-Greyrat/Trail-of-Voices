"""Language metadata shared by dialogue review, export and voice import."""
import json
from pathlib import Path

LANGUAGES = json.loads(Path(__file__).with_name('dialogue_languages.json').read_text('utf-8'))


def language(row, cfg):
    # Projects predating multilingual ASR used Japanese decoding and Japanese subtitles.
    code = row.get('language') or cfg.get('asrLanguage', 'ja')
    return code if code != 'auto' and code in LANGUAGES else 'und'


def decode(model, mel, code, whisper, half):
    options = dict(task='transcribe', without_timestamps=True, temperature=0, fp16=half, sample_len=100)
    if code != 'auto':
        results = model.decode(mel, whisper.DecodingOptions(language=code, **options))
        return [(result, code, None) for result in results]

    # Whisper's normal decode omits the language probabilities. Reuse the encoder
    # output for detection and decoding, grouping mixed-language batches by token.
    features = model.encoder(mel)
    _, probabilities = model.detect_language(features)
    groups = {}
    for i, probs in enumerate(probabilities):
        groups.setdefault(max(probs, key=probs.get), []).append(i)
    output = [None] * len(probabilities)
    for lang, indices in groups.items():
        batch = features if len(groups) == 1 else features[indices]
        results = model.decode(batch, whisper.DecodingOptions(language=lang, **options))
        for i, result in zip(indices, results):
            output[i] = result, lang, round(float(probabilities[i][lang]), 4)
    return output
