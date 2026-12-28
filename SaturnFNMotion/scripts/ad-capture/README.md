# LateGame Arena ad — capture and voice tools

Scratch tools used to film `SaturnFN-LateGameArena-EN/FR` (src/ad). They ran from /tmp/saturnad; paths inside are absolute.

- `rec.swift` / `list.swift`: ScreenCaptureKit recorder of one window, even hidden behind others (`swiftc -O rec.swift -o rec`,
  `./rec <windowID> <seconds> out.mp4`; `./list` prints Fortnite's window ids). Fortnite goes fullscreen on its own Space when a
  match loads: send `console:r.setres 1920x1080w` through MacReflectProbe right after "Athena world is live", or capture stops.
- `fixrb.js`: `node -r fixrb.js Tools/Match/start.js lategame_solo` with `FIX_RB=<matchId>,<seed>` makes the dev LateGame plan
  reproducible (drop spot and circles). `c0cea061…,7d2f0a54…` drops at 68616,25253 near a flat road (66716,25886, ground -1539).
- `shots2.sh <n>`: one match, filmed shot list driven by the probe's video commands (play-emote, orbit, walk, build, equip, wait).
- `tts.py` (Kokoro af_heart ×1.28 EN, ff_siwis ×1.2 FR with phonetic `fr_say` lines) and `align.py` (faster-whisper word
  timings → public/ad/vo/timing.json, copied to src/ad/vo-timing.json).
- `findfont.js` extracts Burbank from a local copy of the 13.40 paks. The ad uses Sofia Sans Condensed when the local Burbank font is absent.
