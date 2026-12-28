import json, soundfile as sf, numpy as np, sys
from faster_whisper import WhisperModel
m = WhisperModel("small", device="cpu", compute_type="int8")
script = json.load(open('/tmp/saturnad/vo/script.json'))
out = {}
for lang in ['en', 'fr']:
    segs = []
    for i, text in enumerate(script[lang]):
        a, sr = sf.read(f'/tmp/saturnad/vo/{lang}/{lang}_{i}.wav', dtype='float32')
        dur = len(a) / sr
        b = np.interp(np.linspace(0, len(a) - 1, int(len(a) * 16000 / sr)), np.arange(len(a)), a).astype(np.float32)
        ws = [w for s in m.transcribe(b, language=lang, word_timestamps=True)[0] for w in s.words]
        disp = text.split()
        if len(ws) == len(disp):
            words = [{'w': d, 's': round(w.start, 3), 'e': round(w.end, 3)} for d, w in zip(disp, ws)]
            how = 'whisper'
        else:
            s0, e0 = (ws[0].start, ws[-1].end) if ws else (0.05, dur - 0.05)
            lens = np.array([len(d) + 2 for d in disp], float); cum = np.concatenate([[0], np.cumsum(lens)]) / lens.sum()
            words = [{'w': d, 's': round(s0 + (e0 - s0) * cum[k], 3), 'e': round(s0 + (e0 - s0) * cum[k + 1], 3)} for k, d in enumerate(disp)]
            how = f'proportional ({len(ws)} vs {len(disp)})'
        print(lang, i, round(dur, 2), how, flush=True)
        segs.append({'file': f'ad/vo/{lang}_{i}.wav', 'dur': round(dur, 3), 'words': words})
    out[lang] = segs
json.dump(out, open(sys.argv[1], 'w'), ensure_ascii=False, indent=1)
