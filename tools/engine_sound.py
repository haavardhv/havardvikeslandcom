"""Makes public/audio/roar.mp3, ignite.mp3 and rumble.mp3 for the rocket.

    python3 tools/engine_sound.py <recording of a distant launch>

The roar and the ignition are synthesised from how a jet makes noise; the rumble is a loop
cut from the recording. Needs numpy, scipy and ffmpeg.
"""
import os, subprocess, sys
import numpy as np
from scipy.signal import butter, sosfilt, sosfiltfilt

SR = 44100
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'audio')
rng = np.random.default_rng(7)


def shaped(n, curve):
    """Gaussian noise with a given spectrum (dB as a function of Hz), repeating after n samples."""
    f = np.fft.rfftfreq(n, 1 / SR)
    z = (rng.normal(size=len(f)) + 1j * rng.normal(size=len(f))) * 10 ** (curve(np.maximum(f, 1)) / 20)
    z[f < 18] = 0
    x = np.fft.irfft(z, n)
    return x / x.std()


def haystack(peak, below, above):
    """The spectrum of turbulent mixing noise: one broad hump."""
    return lambda f: -10 * np.log10((f / peak) ** -below + (f / peak) ** above)


def steepen(x, amount, rounds=6):
    """Loud sound travels faster where the pressure is high, so its waves lean over into small
    shocks. That is what makes a rocket crackle rather than hiss."""
    n = len(x)
    t = np.arange(n, dtype=float)
    for _ in range(rounds):
        at = np.maximum.accumulate(t - amount / rounds * x)       # a wave cannot overtake itself
        at += np.linspace(0, 1e-3, n)
        x = np.interp(t, at, x, period=n)
    return x


def rms(x): return np.sqrt((x ** 2).mean())
def level(x, db): return x * 10 ** (db / 20) / rms(x)
def soft(x, top=0.84): return top * np.tanh(x / top)
def high(x, f, order=2): return sosfilt(butter(order, f, 'high', fs=SR, output='sos'), x, axis=0)


def jet(n):
    """Stereo: a shared source and what each ear hears of its edges."""
    mid = shaped(n, haystack(170, 1.8, 2.0))
    sides = [shaped(n, haystack(330, 1.8, 1.8)) for _ in range(2)]
    flutter = 10 ** (shaped(n, lambda f: np.where((f > 18) & (f < 34), 0.0, -90.0)) * 1.3 / 20)
    out = []
    for s in sides:
        x = steepen(0.8 * mid + 0.6 * s, 5)
        out.append(x * flutter)
    x = np.stack(out, 1)
    # the finer tearing of the gas at the nozzle
    hiss = np.stack([shaped(n, haystack(2600, 2.0, 1.4)) for _ in range(2)], 1)
    burst = np.abs(shaped(n, haystack(24, 2, 2.4)))[:, None] ** 1.5
    return x + 0.075 * hiss * (0.4 + burst)


def pad(x):
    """0.1 s of itself on both sides, so what the codec adds is not heard in the loop."""
    w = int(0.1 * SR)
    return np.vstack([x[-w:], x, x[:w]])


def save(name, x, kbit):
    path = os.path.join(OUT, name + '.mp3')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-map_metadata', '-1',
                    '-c:a', 'libmp3lame', '-b:a', f'{kbit}k', path], input=x.astype(np.float32).tobytes(), check=True)
    d = np.diff(x[:, 0])
    print(f'{name}: {len(x) / SR:.2f} s, {os.path.getsize(path) // 1024} KB, rms {20 * np.log10(rms(x)):.1f} dB, '
          f'peak {np.abs(x).max():.2f}, skewness of the slope {(d ** 3).mean() / d.std() ** 3:.2f}, kurtosis {(d ** 4).mean() / d.std() ** 4:.1f}')


# the roar, heard close by
save('roar', pad(soft(level(jet(11 * SR), -15))), 112)

# ignition: the gas catches with a thump, chokes for a moment, then the jet stands
n = int(2.6 * SR)
t = np.arange(n) / SR
body = jet(n)
thump = np.sin(2 * np.pi * np.cumsum(34 + 62 * np.exp(-t * 9)) / SR) * np.exp(-t * 4.2) * np.minimum(1, t / 0.004)
crack = high(shaped(n, haystack(900, 1.5, 1.2)), 200) * (np.exp(-t * 26) + 0.35 * np.exp(-np.maximum(t - 0.11, 0) * 30) * (t > 0.11))
swell = np.minimum(1, (t / 0.05)) * (np.exp(-t * 5) + 1.0 * (1 - np.exp(-np.maximum(t - 0.12, 0) * 5)) * np.exp(-np.maximum(t - 0.7, 0) * 2.6))
x = 1.5 * thump[:, None] + 0.30 * crack[:, None] + 0.42 * body * swell[:, None]
x *= np.minimum(1, (t[-1] - t) / 0.5)[:, None]
save('ignite', soft(level(x, -13)), 112)

# the rumble that fills the valley
a, d, xf = 5, 17, 5
raw = subprocess.run(['ffmpeg', '-v', 'error', '-ss', str(a), '-t', str(d), '-i', sys.argv[1], '-ac', '2', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True, check=True).stdout
x = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)
x = sosfiltfilt(butter(2, 28, 'high', fs=SR, output='sos'), x, axis=0)
w = xf * SR
k = np.linspace(0, np.pi / 2, w)[:, None]
y = x[:-w].copy()
y[:w] = x[:w] * np.sin(k) + x[-w:] * np.cos(k)
save('rumble', pad(soft(level(y, -15))), 80)
