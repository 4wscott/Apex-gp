# Engine sound banks

`assets/engine.js` holds `ENGINE_BANKS`: loops cut from real F1 cars recorded at the Goodwood Festival of Speed
(Wikimedia Commons, CC BY-SA 3.0; the loops are shared under the same licence).

| bank | source recordings (Commons file names) |
|---|---|
| v8 | `Red Bull-Renault RB5 (2009).ogg` (revs), `Williams-Cosworth FW32 (2010).ogg` (idle, low revs) |
| v10 | `Williams-Renault FW18 (1996).ogg` |
| v6t | `McLaren-Honda MP4 4 (1988) driven by Bruno Senna.ogg` (revs), `Ferrari 126C4 M2 (1984).ogg` (idle) |
| classic | the original four short loops from the FW32 recording |

How a bank is made (`eng.py`, `build_bank.py`):

1. The engine's cycle frequency (rpm / 120) is tracked through each listed segment: harmonic summation over the
   cycle's multiples (minus the half multiples, which rejects the octave below), then a Viterbi path.
2. For each rpm point a run of whole engine cycles is resampled along the tracked phase so every cycle lasts exactly
   one cycle at the target rpm: the pitch is flat, the loop is a whole number of cycles, and one extra cycle
   cross-fades over the seam. Per-cycle level is evened out (the car moves while it accelerates).
3. Each loop's `rpm` label is its own pitch on the game's scale (`real rpm x scale`), so neighbouring loops agree in
   pitch when the game blends them.

The script prints each loop's cycle-to-cycle similarity (normalised autocorrelation at one cycle); 0.6 to 0.85 is a
clean loop, below 0.4 is mostly noise.

Sources: the Commons pages offer an MP3 copy of each file (upload.wikimedia.org/wikipedia/commons/transcoded/...).
Put them in a folder named after the `file` entries in the bank specs (`gw_RedBullRenaultRB5.mp3`, ...) and run with
`SND=that/folder python3 build_bank.py v8.json v8.out.json`. Needs numpy, scipy and ffmpeg.
