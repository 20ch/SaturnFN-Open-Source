import sys, json, soundfile as sf, numpy as np
from kokoro_onnx import Kokoro
k = Kokoro('/tmp/saturnad/tts/kokoro-v1.0.onnx', '/tmp/saturnad/tts/voices-v1.0.bin')
lang, voice, speed, outdir = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]
lines = json.load(open('/tmp/saturnad/vo/script.json'))[lang + ('_say' if lang == 'fr' else '')]
for i, t in enumerate(lines):
    s, sr = k.create(t, voice=voice, speed=speed, lang={'en':'en-us','fr':'fr-fr'}[lang])
    # trim leading/trailing silence
    a = np.abs(s); idx = np.where(a > 0.01)[0]
    s = s[max(0, idx[0]-240): idx[-1]+1200]
    sf.write(f'{outdir}/{lang}_{i}.wav', s, sr)
    print(i, round(len(s)/sr, 2), t, flush=True)
