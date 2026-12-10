# build one engine sound bank: pitch-flattened, whole-cycle loops at a ladder of game rpm points
#   python3 build_bank.py v8.json v8.out.json   (then the loops go into assets/engine.js, ENGINE_BANKS.v8.loops)
import sys, json, base64, io, wave, numpy as np
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from eng import *
SND = os.environ.get('SND', 'snd')   # folder with the source recordings (see README.md)
SR_OUT = 32000
def wav_bytes(y, sr=SR_OUT):
    b = io.BytesIO(); w = wave.open(b, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
    w.writeframes((np.clip(y, -1, 1) * 32767).astype('<i2').tobytes()); w.close(); return b.getvalue()

def build(spec):
    X = {}
    # track every listed segment ([file,] start, end, cycle-frequency range)
    segs = []
    for sg in spec['segments']:
        f, (a, b, lo, hi) = (sg[0], sg[1:]) if isinstance(sg[0], str) else (spec['file'], sg)
        x = X[f] = X.get(f) if f in X else load(os.path.join(SND, f + '.mp3'))
        tt, fc, conf = track(x, a, b, lo, hi)
        ts, ph = phase_curve(tt, fc, t0=a + 0.05, t1=b - 0.05)
        rms = np.sqrt(np.convolve(x[int(a*SR):int(b*SR)] ** 2, np.ones(2048) / 2048, 'same'))
        segs.append(dict(a=a, b=b, tt=tt, fc=fc, conf=conf, ts=ts, ph=ph, rms=rms, x=x))
    loops = []
    for g in spec['targets']:
        real = g['real'] if 'real' in g else g['game'] / spec['scale']; g.setdefault('game', real * spec['scale'])
        fc_t = real / 120
        best = None
        for si, S in enumerate(segs):
            if 'seg' in g and g['seg'] != si: continue
            tt, fc, conf = S['tt'], S['fc'], S['conf']
            ok = (np.abs(fc / fc_t - 1) < g.get('tol', 0.05)) & (tt > S['a'] + 0.15) & (tt < S['b'] - 0.15) & (conf > 1.3)
            for i in np.flatnonzero(ok):
                r = S['rms'][min(len(S['rms']) - 1, int((tt[i] - S['a']) * SR))]
                score = conf[i] * (r ** 0.5) - 3 * abs(fc[i] / fc_t - 1)
                if best is None or score > best[0]: best = (score, si, tt[i])
        if not best: print('  no source for', g); continue
        _, si, tc = best; S = segs[si]
        N = int(np.clip(round(g.get('dur', 0.3) * fc_t), 8, 60))
        # keep the span of source revs within +-7%: fewer cycles where the revs move fast
        while N > 6:
            i0 = np.searchsorted(S['tt'], tc - N / fc_t / 2); i1 = np.searchsorted(S['tt'], tc + N / fc_t / 2)
            span = S['fc'][i0:i1 + 1]; 
            if len(span) and span.max() / span.min() < 1.14: break
            N -= 2
        y, L = flat_loop(S['x'], S['ts'], S['ph'], tc, N, fc_t, SR_OUT)
        spc = L / N; k = int(round(spc))
        ac = np.dot(y[:-k], y[k:]) / np.sqrt(np.dot(y[:-k], y[:-k]) * np.dot(y[k:], y[k:]))   # cycle-to-cycle similarity
        lab = int(round(real * spec['scale']))   # the label is the loop's own pitch on the game's scale (blends must agree in pitch)
        loops.append(dict(name=g.get('name', f"{lab}"), rpm=lab, y=y, src=f"{tc:.2f}s seg{si}", N=N, ac=ac, real=real))
        print(f"  label {lab:6d}  real {real:6.0f}  from {tc:6.2f}s  {N:2d} cycles  {L/SR_OUT*1000:5.0f} ms  cycle similarity {ac:.2f}")
    # loudness: each loop to the reference curve (rising gently with revs)
    for l in loops:
        rms = np.sqrt(np.mean(l['y'] ** 2)); tgt = 10 ** ((-14.8 + 1.8 * np.clip((l['rpm'] - 4200) / 8300, 0, 1)) / 20) * spec.get('gain', 1)
        l['y'] = l['y'] * tgt / rms
        pk = np.abs(l['y']).max()
        if pk > 0.98: l['y'] *= 0.98 / pk
    return loops

if __name__ == '__main__':
    spec = json.load(open(sys.argv[1])); loops = build(spec)
    out = [{'name': l['name'], 'rpm': l['rpm'], 'data': 'data:audio/wav;base64,' + base64.b64encode(wav_bytes(l['y'])).decode()} for l in loops]
    json.dump({'id': spec['id'], 'label': spec['label'], 'credit': spec['credit'], 'loops': out}, open(sys.argv[2], 'w'))
    print('  ->', sys.argv[2], round(os.path.getsize(sys.argv[2]) / 1024), 'KB')
