<div align="center">

# 🎬 CineGrade

### Real-Time Neural Anime Upscaling, 165 Hz WebGPU Frame Gen & Cinema Color Grading — **Straight in Your Browser.**

[![Version](https://img.shields.io/badge/version-2.2.1-f59e0b?style=for-the-badge)](manifest.json)
[![Manifest V3](https://img.shields.io/badge/Chrome%20%7C%20Brave%20%7C%20Edge-MV3-22d3ee?style=for-the-badge)](#install-in-60-seconds)
[![Engine](https://img.shields.io/badge/WebGPU%20%2B%20WebGL2-Zero%20Deps-34d399?style=for-the-badge)](#architecture-highlights)
[![Size](https://img.shields.io/badge/Size-~5%20MB%20Offline-a78bfa?style=for-the-badge)](#compatibility--hardware-scaling)
[![Code License](https://img.shields.io/badge/Code-MIT-blue?style=for-the-badge)](LICENSE)
[![Weights License](https://img.shields.io/badge/FG2%20Weights-CC%20BY--NC%204.0-rose?style=for-the-badge)](vendor/flyhigh/WEIGHTS_LICENSE.md)

**No Python. No TensorRT setup. No cloud. No tracking. No build step.**  
Just load unpacked and watch `24 fps` anime turn into **`2880×2160 · 165 fps`** locally on your GPU.

[Features](#-what-it-does) · [Benchmarks](#-live-benchmarks) · [Architecture](#-architecture-highlights) · [Install](#-install-in-60-seconds) · [Roadmap](#-roadmap--good-first-prs) · [License](#-license--legal)

<br />

<img src="docs/ui-watch.png" alt="CineGrade running Anime4K v4.1 Best + 2x Upscale + FlyHighFG2 at 2880x2160 165 fps" width="330" />
&nbsp;&nbsp;&nbsp;
<img src="docs/ui-auto-director.png" alt="CineGrade Auto Director adapting a Look live to Classic Anime" width="330" />

</div>

---

## ⚡ What It Does

Most extensions either apply a lazy CSS filter *or* only upscale *or* only interpolate. **CineGrade chains the whole mastering stack into one real-time GPU pipeline:**

| Stage | Engine | What You Get |
|---|---|---|
| **AI Motion** | `FlyHighFG2` / `FG2s` *(WebGPU + WGSL)* | Real neural RIFE-family frame gen (`Off` · **`Neural 2×`** `48 fps` · **`Auto Hz`** up to **`165 fps`**) with anime held-cel detection, scene-cut guard, repeating-pattern repair & subtitle protection. |
| **No Halos** | `Anime4K_Clamp_Highlights` *(GLSL ES 3.00)* | Measures `5×5` local max luma before AI restore and clamps bright edge overshoot right after — kills white halos around eyes, hair, and shirts. |
| **AI Clarity** | `Anime4K v4.1` *(verbatim MIT weights)* | `Off` · `Fast` (`CNN-S`, 4p) · `Daily` (`CNN-M`, 8p) · `Best` (`CNN-VL`, 17p) · **`GAN`** (`GAN-UUL`, 18p) in `RGBA16F` FBOs. |
| **2× Super-Res** | **`ArtCNN C4F16` / `DN`** *(MIT, 4-target MRT)* or `Anime4K x2` | Exact `2×` neural upscaling for streams `≤ 1440px` (`1440×1080 → 2880×2160`). Choose **Anime4K**, **ArtCNN C4F16** (4× faster than C4F32 in WebGL2, zero waxiness), or **ArtCNN DN** (built-in denoise for older anime). |
| **Auto Director** | Local `160×90` CV *(`< 0.3 ms` CPU)* | **`Auto Tune`** reshapes your active Look to each show's contrast, blacks, palette, softness, noise, classic-film paper grain & live scene lighting (without mutating your saved preset). **`Auto AI`** picks the right pipeline with hysteresis. |
| **Cinema Grade** | Single-pass WebGL2 compositor + Temporal Anti-Shimmer | 9 calibrated Looks, **8 built-in MIT `.cube` Film LUTs** (`Kodak 2383`, `2393`, `Fuji 3513`, `3510`, `Portra 400`, `Velvia 50`, `Classic Chrome`, `Ektar 100`), 34 sliders (incl. **`Anti-Shimmer`**), custom texture overlays, god-rays, bloom, halation, paper grain, deband, A/B Split wipe & `Hold RAW`. |

---

## 📊 Live Benchmarks

Verified live on an **RTX 5050 Laptop GPU (8 GB GDDR7)** · Ryzen 9 8940HX · `1920×1200 @ 165 Hz` · Brave:

| Source | AI Clarity | `2×` | AI Motion | Output | GPU 3D | CPU | Temp |
|---|---|---:|---|---|---:|---:|---:|
| Anime (`1440×1080`, `24 fps`) | **`Best`** (`CNN-VL`) | ON | **`Auto Hz`** | **`2880×2160 · 165 fps`** | — | — | — |
| YouTube (`2560×1440`, `24 fps`) | **`Daily`** (`CNN-M`) | OFF | **`Auto Hz`** | **`2560×1440 · 165 fps`** | **`64%`** | `15%` | — |
| YouTube (`2560×1440`, `24 fps`) | **`GAN`** (`GAN-UUL`) | OFF | **`Auto Hz`** | **`2560×1440 · 90 fps`** | `98%` | `12%` | — |
| YouTube (`2560×1440`, `24 fps`) | **`GAN`** (`GAN-UUL`) | OFF | **`Neural 2×`** | **`2560×1440 · 48 fps`** | `75%` | `18%` | — |
| Anime (`1440×1080`, `24 fps`) | **`GAN`** (`GAN-UUL`) | ON | **`Neural 2×`** | **`2880×2160 · 48 fps`*** | `34%–85%` | `7%` | **`60°C`** |

*\*Held anime drawings drop to ~`34%` GPU automatically via `FlyHighFG2`'s held-frame detector and jump back up on camera pans/motion.*

> Got numbers from a different GPU (Intel Arc, AMD RX, RTX 30/40/50, Apple Silicon)? Open a PR or Issue and we'll add them!

---

## 🧠 Architecture Highlights

Why developers find this codebase fun to hack on:

1. **Zero-copy hybrid WebGPU → WebGL2 handoff** — `FlyHighFG2` runs on WebGPU (`importExternalTexture`), renders into a mounted GPU-backed backing surface, and hands frames straight into WebGL2 (`texImage2D`) **in the exact same animation turn** before Chromium clears the swap buffer.
2. **Strict forward pipeline order:**
   ```mermaid
   flowchart LR
     A["Raw Video<br/>(24 fps)"] --> B["FlyHighFG2<br/>WebGPU (48–165 fps)"]
     B --> C["Clamp Pre-Stats<br/>(5×5 max luma)"]
     C --> D["Anime4K v4.1<br/>CNN / GAN Restore"]
     D --> E["Clamp Apply<br/>(No Halos)"]
     E --> F["2× Neural Upscale<br/>(CNN or GAN)"]
     F --> G["Auto Director +<br/>Grade + FX + 3D LUT"]
     G --> H["Screen"]
   ```
3. **Zero build step, zero npm dependencies** — Plain modern JS, GLSL ES 3.00, and WGSL/WASM. Edit a file, hit **Reload** in `chrome://extensions`, done.
4. **Hardened WebGL2 hygiene** — High-water texture-unit unbinding (`unbindExtraUnits`) eliminates ANGLE feedback loops across 50+ FBO passes; `desynchronized: false` prevents Optimus hybrid-GPU tearing; `requestVideoFrameCallback()` gives **0% idle GPU** when paused.
5. **Non-destructive Auto Director** — Computes Rec.709 histogram quantiles, flatness, dark-ink edge ratio, acutance, and flat-area noise floor from a `160×90` thumbnail. Applies EMA-smoothed offsets *only at render time* — your saved presets and sliders never jitter or get overwritten.
6. **Cross-origin iframe aware** — Probes and auto-injects across embedded video players (`allFrames: true`, `match_about_blank`, `match_origin_as_fallback`) and inherits the parent tab's pinned profile.

---

## 🚀 Install in 60 Seconds

```bash
git clone https://github.com/ysh1318/CineGrade.git
```

1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
2. Turn **Developer mode** ON (top right).
3. Click **Load unpacked** → select the `CineGrade` folder.
4. Pin **CineGrade**, open any non-DRM video, click **Dock** (or press `Alt+Shift+S`) for the persistent Side Panel.

| Shortcut | Action |
|---|---|
| `Alt+Shift+G` | Toggle CineGrade On / Off |
| `Alt+Shift+C` | Toggle A/B Split Compare |
| `Alt+Shift+S` | Open dockable Side Panel |

---

## 💻 Compatibility & Hardware Scaling

Only **`~5 MB` total** — every AI model, shader, and WebGPU/WASM runtime is bundled locally with **zero post-install downloads** (works 100% offline).

| Hardware Tier | Recommended Settings | Expected Experience |
|---|---|---|
| **Integrated GPU** *(Intel Iris / AMD iGPU)* | `Fast` (`CNN-S`) + `No Halos` + `AI Motion: Off` *(auto-uses lighter `FlyHighFG2s` when enabled)* | Native res, crisp color & lines |
| **Mid-Range GPU** *(GTX / RTX 3050–4050)* | `Daily` (`CNN-M`) + `No Halos` + `Neural 2×` | Smooth `1080p · 48 fps` |
| **High-End / 120–165 Hz** *(RTX 4060 / 5050+)* | `Best` (`CNN-VL`) + `2× Upscale` + `No Halos` + `Auto Hz` *(or `GAN` + `Neural 2×`)* | Up to **`2880×2160 · 165 fps`** |

- **Browsers:** Chrome / Brave / Edge 121+ with WebGL2 (`EXT_color_buffer_half_float` or `float`) and WebGPU.
- **DRM streams:** Netflix, Prime Video, and Disney+/Hotstar use hardware DRM (`video.mediaKeys`) that blocks pixel shaders across all browsers. CineGrade detects DRM automatically and stays bypassed.
- **Privacy:** 100% local processing, zero servers, zero tracking. See [PRIVACY.md](PRIVACY.md).

---

## 🤝 Roadmap & Good First PRs

Want to contribute? Read [CONTRIBUTING.md](CONTRIBUTING.md) and grab one of these:

- [ ] **Firefox support** (`browser.*` MV3 compatibility + WebGPU testing)
- [ ] **Community GPU benchmark table** (Arc, AMD RX, RTX 30/40/50, Apple Silicon)
- [ ] **Pure WebGPU port** of the Anime4K v4.1 & grading passes (removes the WebGPU→WebGL2 handoff entirely!)
- [ ] **Per-series / title profiles** on top of per-site pinning (e.g., separate Looks per YouTube channel or anime series)
- [ ] **Live FPS / frame-time sparkline** inside the Side Panel
- [ ] **Additional calibrated Looks & `.cube` preset packs** (e.g., Studio Ghibli warm, Cyberpunk OLED, 35mm monochrome)
- [ ] **Local video file drag-and-drop player** helper page (`file://` friendly)

---

## 🗂 Project Structure

```text
CineGrade/
├── manifest.json              # MV3 config (v2.1.0), CSP, permissions, shortcuts
├── background/
│   └── service-worker.js      # Commands, parent-tab host lookup & badge handler
├── shared/
│   └── config.js              # Defaults, 33-slider schema & 9 built-in Looks
├── content/
│   ├── anime4k-cnn.js         # Verbatim MIT Anime4K v4.1 CNN/GAN shader weights
│   ├── auto-director.js       # Local 160×90 Show-DNA & live scene analyzer
│   ├── rife-engine.js         # FlyHighFG2 WebGPU neural frame gen bridge
│   ├── lut-parser.js          # .cube 3D LUT parser & RGB packer
│   ├── shader-engine.js       # Multi-pass WebGL2 compositor + CSS fallback
│   └── content.js             # Video picker, iframe sync & Shadow DOM HUD toast
├── studio/
│   ├── studio.css             # Accessible dark grading UI
│   └── studio.js              # Shared 3-tab controller (popup + side panel)
├── vendor/
│   ├── anime4k/               # MIT LICENSE + upstream Anime4K v4.1 GLSL
│   └── flyhigh/               # FlyHigh runtime, weights & license notices
├── popup/popup.html           # Toolbar popup entry
├── sidepanel/sidepanel.html   # Dockable side panel entry
├── icons/                     # 16×16, 48×48, 128×128 PNG icons
├── CONTRIBUTING.md            # Zero-build dev workflow & PR checklist
├── PRIVACY.md                 # Local-only privacy policy
└── LICENSE                    # MIT (CineGrade code) + third-party carve-outs
```

---

## ⚖️ License & Legal

**Strict license separation — read before forking or packaging:**

| Component | Upstream | License | Commercial Use? |
|---|---|---|---|
| **CineGrade** code & UI | This repo | **MIT** ([LICENSE](LICENSE)) | Yes |
| **Anime4K v4.1** shaders & weights | [bloc97/Anime4K](https://github.com/bloc97/Anime4K) | **MIT** ([vendor/anime4k/LICENSE](vendor/anime4k/LICENSE)) | Yes |
| **ArtCNN C4F16 / DN** super-res | [Artoriuz/ArtCNN](https://github.com/Artoriuz/ArtCNN) | **MIT** ([vendor/artcnn/LICENSE](vendor/artcnn/LICENSE)) | Yes |
| **Built-in Film LUTs** (8 `.cube` stocks) | [YahiaAngelo/Film-Luts](https://github.com/YahiaAngelo/Film-Luts) | **MIT** ([vendor/film-luts/LICENSE](vendor/film-luts/LICENSE)) | Yes |
| **Framegen** adapters / **FlyHigh** runtime | [MONZikWasTaken/Framegen](https://github.com/MONZikWasTaken/Framegen) / [FlyHigh](https://github.com/getflyhigh/flyhigh-engine) | **MIT / Apache-2.0** ([FRAMEGEN_MIT_LICENSE.txt](vendor/flyhigh/FRAMEGEN_MIT_LICENSE.txt)) | Yes |
| **FlyHighFG2 / FG2s** weights (`flyhighfg2*.bin/.json`) | `vendor/flyhigh/` | **CC BY-NC 4.0** ([WEIGHTS_LICENSE.md](vendor/flyhigh/WEIGHTS_LICENSE.md)) | **NO — non-commercial only** |

- **Non-commercial distribution only while bundled with `FlyHighFG2`/`FG2s` weights.** Do not sell, monetize, or ship those weights in a paid product or ad-monetized build without a separate commercial license from the upstream FlyHigh maintainers.
- **No DRM bypass.** CineGrade intentionally skips DRM-protected media (`video.mediaKeys`). Users are responsible for complying with applicable laws and site terms.
- **Provided "AS IS"** without warranty or liability of any kind. See [LICENSE](LICENSE) for full terms.
