# engine pitch tracking and pitch-flattened loop making
import subprocess, numpy as np
from scipy.signal import stft
SR = 44100
def load(f, sr=SR):
    raw = subprocess.run(['ffmpeg','-v','error','-i',f,'-ac','1','-ar',str(sr),'-f','f32le','-'],capture_output=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)

def track(x, t0, t1, fc_lo, fc_hi, n=4096, hop=256, K=36, fmax=3500, jump=0.02, sr=SR):
    """cycle frequency (rpm/120) of an engine through x[t0:t1]: harmonic summation over cycle multiples,
    minus the in-between half multiples (rejects the octave below), then a Viterbi path with limited jumps"""
    s = x[int(t0*sr):int(t1*sr)]
    f, t, Z = stft(s, sr, nperseg=n, noverlap=n-hop, boundary=None, padded=False)
    M = np.abs(Z) ** 0.5                       # compressed magnitudes
    M /= (M.mean(axis=0, keepdims=True) + 1e-9)
    grid = np.exp(np.arange(np.log(fc_lo), np.log(fc_hi), 0.002))
    df = f[1] - f[0]
    score = np.zeros((len(grid), M.shape[1]))
    for k in range(1, K + 1):
        for w, mul in ((1.0, k), (-0.6, k - 0.5)):
            fr = grid * mul; ok = fr < fmax
            if not ok.any(): continue
            b = fr[ok] / df; i0 = np.floor(b).astype(int); a = (b - i0)[:, None]
            score[ok] += w * ((1 - a) * M[i0] + a * M[i0 + 1])
    # Viterbi: log-frequency steps of at most `jump` per frame
    J = int(np.ceil(np.log(1 + jump) / 0.002)); nG, nT = score.shape
    acc = score[:, 0].copy(); back = np.zeros((nG, nT), int)
    for j in range(1, nT):
        best = np.full(nG, -1e18); arg = np.zeros(nG, int)
        for d in range(-J, J + 1):
            sh = np.roll(acc, d) - 0.02 * abs(d)
            if d > 0: sh[:d] = -1e18
            elif d < 0: sh[d:] = -1e18
            m = sh > best; best[m] = sh[m]; arg[m] = (np.arange(nG) - d)[m]
        acc = best + score[:, j]; back[:, j] = arg
    path = np.zeros(nT, int); path[-1] = int(np.argmax(acc))
    for j in range(nT - 1, 0, -1): path[j - 1] = back[path[j], j]
    conf = score[path, np.arange(nT)] / (np.median(score, axis=0) + 1e-9)
    return t + t0, grid[path], conf

def phase_curve(tt, fc, sr=SR, t0=None, t1=None):
    """cycle phase (in cycles) at every sample between t0 and t1, from the tracked cycle frequency"""
    ts = np.arange(int(t0 * sr), int(t1 * sr)) / sr
    f = np.interp(ts, tt, fc)
    return ts, np.cumsum(f) / sr

def flat_loop(x, ts, ph, centre_t, cycles, out_fc, sr_out, sr=SR, xfade=1):
    """`cycles` engine cycles around centre_t, resampled so each lasts exactly 1/out_fc s: the pitch is flat, the
    loop is a whole number of cycles long, and one extra cycle cross-fades over the seam"""
    pc = np.interp(centre_t, ts, ph); p0 = np.floor(pc - cycles / 2)
    L = int(round(cycles * sr_out / out_fc)); spc = L / cycles           # samples per cycle (out)
    n = np.arange(L + int(round(xfade * spc)))
    phase = p0 + n / spc
    tsrc = np.interp(phase, ph, ts)                                      # source time for each output sample
    y = np.interp(tsrc * sr, np.arange(len(x)), x)                        # (linear interp: the source is band-limited at 44.1k, output at <= 32k)
    # level: even out the car moving / the revs changing within the loop (per-cycle RMS, smoothed)
    cyc = (phase - p0).astype(int); r = np.array([np.sqrt(np.mean(y[cyc == c] ** 2) + 1e-12) for c in range(cyc.max() + 1)])
    r = np.convolve(np.r_[r[0], r, r[-1]], [0.25, 0.5, 0.25], 'valid'); g = np.interp((phase - p0), np.arange(len(r)) + 0.5, 1 / r)
    y = y * g
    # seam: the extra cycle fades in over the first one
    X = len(n) - L; w = np.sin(np.linspace(0, np.pi / 2, X)) ** 2
    out = y[:L].copy(); out[:X] = out[:X] * w + y[L:L + X] * (1 - w)
    return out, L
