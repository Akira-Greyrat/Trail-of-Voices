"""Private line protocol for one resident Irodori runtime. Run in the selected TTS Python."""
import json
import os
import sys
import time
import traceback


def main():
    # Match infer.py's module resolution without installing into the external runtime.
    sys.path.insert(0, os.getcwd())
    runtime = None
    for line in sys.stdin:
        job = json.loads(line)

        def send(event, **values):
            # Third-party logs may be missing a final newline.
            print('\n'+job['marker']+json.dumps(dict(event=event, **values)), flush=True)

        try:
            start = time.perf_counter()
            if runtime is None:
                from irodori_tts.inference_runtime import InferenceRuntime, RuntimeKey, SamplingRequest, save_wav
                runtime = InferenceRuntime.from_key(RuntimeKey(
                    checkpoint=job['checkpoint'], codec_repo=job['codec'],
                    model_device='cuda', codec_device='cuda', model_precision='bf16'))
            if job.get('preload'):
                send('done', elapsed=round(time.perf_counter()-start, 3))
                continue
            send('ready')
            start = time.perf_counter()
            request = SamplingRequest(**job['request'])
            result = runtime.synthesize(request, log_fn=None,
                step_callback=lambda done, total: send('step', done=done, total=total))
            save_wav(job['output'], result.audio, result.sample_rate)
            print('[seed] used_seed:', result.used_seed)
            for name, seconds in result.stage_timings:
                print(f'[timing] {name}: {seconds*1000:.1f} ms')
            print(f'[timing] total_to_decode: {result.total_to_decode:.3f} s')
            del result, request
            send('done', elapsed=round(time.perf_counter()-start, 3))
        except Exception as exc:
            traceback.print_exc()
            send('error', message=str(exc)[-420:] or type(exc).__name__)
            # Never reuse a possibly corrupted CUDA context or a half-switched adapter.
            return


if __name__=='__main__':
    main()