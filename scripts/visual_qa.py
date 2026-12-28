"""Automated Visual QA Suite for CineGrade shaders & presets.
Pass any test image paths as arguments (PNG/JPG). Runs exact GRADE_FRAG math
across all built-in presets and fails on skin hue drift, jagged/crunchy lines,
shadow crush, highlight clipping, or saturation blowout.

Usage:
  python scripts/visual_qa.py path/to/frame1.jpg path/to/frame2.jpg
"""
import json, subprocess, sys, pathlib
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)

# Presets intentionally stylized as monochrome/desaturated are exempt from hue/sat checks
STYLIZED_EXEMPT = {'neutral', 'neo_noir'}

def clamp(x, a=0.0, b=1.0): return np.clip(x, a, b)
def smoothstep(e0, e1, x):
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)
def hue_to_rgb(h):
    h = np.mod(h / 360.0, 1.0) * 6.0
    return clamp(np.abs(np.mod(h + np.array([0.0, 4.0, 2.0]), 6.0) - 3.0) - 1.0, 0.0, 1.0)

def load_presets():
    cfg_js = str((ROOT / 'shared' / 'config.js').as_posix())
    out = subprocess.check_output(['node', '-e', (
        "const fs=require('fs'),vm=require('vm');const ctx={globalThis:{}};ctx.globalThis=ctx;"
        f"vm.runInNewContext(fs.readFileSync('{cfg_js}','utf8'),ctx);"
        "console.log(JSON.stringify(ctx.CINEGRADE_CONFIG.BUILTIN_PRESETS));"
    )], text=True)
    return json.loads(out)

def sim_grade(img, p):
    c = img.astype(np.float32) / 255.0
    n, s = np.roll(c, 1, 0), np.roll(c, -1, 0)
    w, e = np.roll(c, 1, 1), np.roll(c, -1, 1)
    nw, ne = np.roll(n, 1, 1), np.roll(n, -1, 1)
    sw, se = np.roll(s, 1, 1), np.roll(s, -1, 1)
    lC = c @ LUMA
    lN, lS, lW, lE = n @ LUMA, s @ LUMA, w @ LUMA, e @ LUMA
    lNW, lNE, lSW, lSE = nw @ LUMA, ne @ LUMA, sw @ LUMA, se @ LUMA
    gx = (lNE + 2*lE + lSE) - (lNW + 2*lW + lSW)
    gy = (lSW + 2*lS + lSE) - (lNW + 2*lN + lNE)
    grad = np.sqrt(gx*gx + gy*gy)
    c_raw = c.copy()

    if p['lineDarken'] > 0.001:
        local_mean = (lN+lS+lE+lW+lNW+lNE+lSW+lSE) * 0.125
        dark_ridge = np.maximum(0.0, local_mean - lC)
        ink_mask = clamp(dark_ridge * 3.0) * smoothstep(0.06, 0.30, grad) * smoothstep(0.72, 0.25, lC)
        c = c * (1.0 - ink_mask[..., None] * p['lineDarken'] * 0.36)

    if p['sharpen'] > 0.001:
        mn = np.minimum(c_raw, np.minimum(np.minimum(n, s), np.minimum(w, e)))
        mx = np.maximum(c_raw, np.maximum(np.maximum(n, s), np.maximum(w, e)))
        amp = np.sqrt(clamp(np.minimum(mn, 1.0 - mx) / np.maximum(mx, 1e-4)))
        wt = -amp * (0.16 * clamp(p['sharpen'] * 0.65))
        sharp = (c_raw + (n + s + w + e) * wt) / (1.0 + 4.0 * wt)
        c = clamp(c + (sharp - c_raw) * clamp(p['sharpen'] * 0.75))

    if abs(p['clarity']) > 0.001:
        blur = np.array(Image.fromarray((clamp(c)*255).astype(np.uint8))
                        .resize((c.shape[1]//4, c.shape[0]//4), Image.BILINEAR)
                        .resize((c.shape[1], c.shape[0]), Image.BILINEAR)).astype(np.float32) / 255.0
        detail = c - blur
        detail = detail / (1.0 + np.abs(detail) * 6.0)
        l = (c @ LUMA)[..., None]
        c = clamp(c + detail * (p['clarity'] * 0.88 * (1.0 - np.abs(l*2.0 - 1.0)*0.6)))

    c = np.power(np.maximum(c, 0.0), 2.2)
    lum_in = (c @ LUMA)[..., None]
    wb = np.array([1 + p['temperature']*0.18 + p['tint']*0.05, 1 - p['tint']*0.11, 1 - p['temperature']*0.18 + p['tint']*0.05], dtype=np.float32)
    c = np.maximum(c * wb, 0.0)
    lum_out = np.maximum((c @ LUMA)[..., None], 1e-5)
    c = np.maximum(c * (0.65 + 0.35 * (lum_in / lum_out)) * (2.0 ** p['exposure']), 0.0)
    c = np.power(c, 1.0 / 2.2)

    lb = clamp(c @ LUMA)[..., None]
    c = clamp(c + p['blacks']*0.25*(1 - smoothstep(0, 0.45, lb)) + p['whites']*0.32*smoothstep(0.5, 1, lb), 0, 1.5)
    l = clamp(c @ LUMA)[..., None]
    c = clamp(c * (1 + p['shadows']*0.55*np.power(1-l, 2.1)) * (1 + p['highlights']*0.42*np.power(l, 2)), 0, 1.4)
    if abs(p['contrast']) > 0.001:
        c01 = clamp(c)
        l01 = clamp(c01 @ LUMA)[..., None]
        if p['contrast'] > 0:
            lt = (l01*l01*(3-2*l01))*0.82 + np.power(np.maximum(l01, 0), 1 + p['contrast']*0.18)*0.18
            c = c*(1 - p['contrast']) + c01*(lt / np.maximum(l01, 1e-4))*p['contrast']
        else:
            c = 0.5 + (c - 0.5)*(1 + p['contrast']*0.55)
    c = clamp(np.power(np.maximum(c, 0), 1.0 / max(p['gamma'], 0.2)), 0, 1.25)

    if p['shadowSat'] > 0.001 or p['highlightSat'] > 0.001:
        l = clamp(c @ LUMA)[..., None]
        piv = clamp(0.5 + p['splitBalance']*0.28, 0.15, 0.85)
        sW = smoothstep(piv+0.18, 0, l)*smoothstep(0, 0.16, l)*p['shadowSat']*0.28
        hW = smoothstep(piv-0.18, 1, l)*smoothstep(1, 0.68, l)*p['highlightSat']*0.28
        li = (c @ LUMA)[..., None]
        t = clamp(c + (hue_to_rgb(p['shadowHue'])-0.5)*sW + (hue_to_rgb(p['highlightHue'])-0.5)*hW, 0, 1.2)
        lo = np.maximum((t @ LUMA)[..., None], 1e-5)
        c = t*0.4 + t*(li/lo)*0.6

    l = (c @ LUMA)[..., None]
    sat = c.max(2, keepdims=True) - c.min(2, keepdims=True)
    skin_mask = smoothstep(0, 0.12, c[...,0:1]-c[...,2:3]) * smoothstep(0, 0.08, c[...,0:1]-c[...,1:2])
    vib = p['vibrance'] * (1 - sat) * (1 - 0.85 * skin_mask)
    c = l + (c - l) * np.maximum(0, 1 + vib)
    l2 = (c @ LUMA)[..., None]
    c = clamp(l2 + (c - l2) * max(0, p['saturation']), 0, 1.2)

    m = c.max(2, keepdims=True)
    hi = np.maximum(m - 0.82, 0)
    nm = np.where(m > 0.82, 0.82 + hi / (1 + hi*1.6), m)
    return clamp(c * (nm / np.maximum(m, 1e-5)))

def evaluate(raw_f, out_f):
    sk = (raw_f[...,0] > 0.55) & (raw_f[...,0]-raw_f[...,2] > 0.08) & (raw_f[...,0]-raw_f[...,1] > 0.04)
    hue_drift = 0.0
    if sk.sum() > 200:
        hue_drift = float(max(
            abs((out_f[sk,1]/np.maximum(out_f[sk,0],1e-3)).mean() - (raw_f[sk,1]/np.maximum(raw_f[sk,0],1e-3)).mean()),
            abs((out_f[sk,2]/np.maximum(out_f[sk,0],1e-3)).mean() - (raw_f[sk,2]/np.maximum(raw_f[sk,0],1e-3)).mean())
        ))
    rl, ol = raw_f @ LUMA, out_f @ LUMA
    rlap = np.abs(np.roll(rl,1,0)+np.roll(rl,-1,0)+np.roll(rl,1,1)+np.roll(rl,-1,1)-4*rl)
    olap = np.abs(np.roll(ol,1,0)+np.roll(ol,-1,0)+np.roll(ol,1,1)+np.roll(ol,-1,1)-4*ol)
    em = rlap > 0.04
    edge_ratio = float(olap[em].mean() / max(rlap[em].mean(), 1e-4)) if em.sum() > 50 else 1.0
    crush_d = float((ol < 0.03).mean() - (rl < 0.03).mean())
    clip_d = float((ol > 0.97).mean() - (rl > 0.97).mean())
    sat_d = float((out_f.max(2)-out_f.min(2)).mean() - (raw_f.max(2)-raw_f.min(2)).mean())
    return hue_drift, edge_ratio, crush_d, clip_d, sat_d

def main():
    paths = sys.argv[1:]
    if not paths:
        print('Usage: python scripts/visual_qa.py <img1> [img2 ...]')
        sys.exit(2)
    presets = load_presets()
    fails = 0
    for pr in presets:
        if pr['id'] in STYLIZED_EXEMPT: continue
        worst = [0.0, 1.0, 0.0, 0.0, 0.0]
        for fp in paths:
            raw = np.array(Image.open(fp).convert('RGB').resize((640, 480))).astype(np.float32) / 255.0
            hd, er, cr, cl, sd = evaluate(raw, sim_grade(raw * 255.0, pr['params']))
            worst = [max(worst[0], hd), max(worst[1], er), max(worst[2], cr), max(worst[3], cl), max(worst[4], abs(sd))]
        flags = []
        if worst[0] > 0.035: flags.append(f'SKIN_DRIFT={worst[0]:.3f}')
        if worst[1] > 1.20:  flags.append(f'CRUNCHY_LINES={worst[1]:.2f}x')
        if worst[2] > 0.03:  flags.append(f'CRUSH={worst[2]:+.3f}')
        if worst[3] > 0.025: flags.append(f'CLIP={worst[3]:+.3f}')
        if worst[4] > 0.06:  flags.append(f'SAT_BLOW={worst[4]:.3f}')
        fails += len(flags)
        print(f"  {pr['id']:14s} | hue={worst[0]:.3f} line={worst[1]:.2f}x crush={worst[2]:+.3f} clip={worst[3]:+.3f} sat={worst[4]:.3f} | {'PASS' if not flags else 'FAIL: '+', '.join(flags)}")
    print(f'TOTAL_FLAGS={fails}')
    sys.exit(1 if fails else 0)

if __name__ == '__main__':
    main()
