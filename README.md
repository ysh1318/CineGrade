# CineGrade

**Real-time GPU video enhancer, neural frame generator & cinema color grader for Chrome, Brave, and Edge (Manifest V3).**

Upscale anime with **Anime4K v4.1 GAN & CNN**, generate real neural in-between frames up to **165 Hz** with **FlyHighFG2 (WebGPU)**, auto-adapt your Look to every show with **Auto Director**, and grade any non-DRM web video with `.cube` 3D LUTs, textures, and A/B split compare — **100% locally on your GPU, zero Python, zero servers.**

<p align="center">
  <img src="docs/ui-watch.png" alt="CineGrade Watch Panel running Anime4K v4.1 + 2x Upscale + FlyHighFG2 at 2880x2160 165 fps" width="340" />
  &nbsp;&nbsp;
  <img src="docs/ui-auto-director.png" alt="CineGrade Auto Director adapting a Look dynamically to Classic Anime" width="340" />
</p>

---

## Features (v2.1.0)

- **AI Clarity (`Anime4K v4.1`)** — Verbatim MIT-licensed pretrained weights (`content/anime4k-cnn.js`, zero external fetches):
  - `Off` | `Fast` (`CNN-S`, 4p) | `Daily` (`CNN-M`, 8p) | `Best` (`CNN-VL`, 17p) | **`GAN`** (`GAN-UUL`, 18p)
  - **`No Halos`** — `5×5` local max luma clamp (`Anime4K_Clamp_Highlights`) kills bright edge ringing/glowing.
  - **`2× Upscale`** — Exact `2×` neural super-resolution (`CNN-x2-M` or `GAN-x2-M` in GAN mode) for streams ≤ `1440px` max edge (e.g., `1440×1080 → 2880×2160` supersampling).
- **AI Motion (`FlyHighFG2 · WebGPU`)** — Real neural RIFE-family frame interpolation (lazy-loaded, `0 MB` overhead when `Off`):
  - `Off` | **`Neural 2×`** (`48 fps`) | **`Auto Hz`** (scales smoothly up to your display refresh rate — e.g. `165 Hz`)
  - Built-in anime held-frame detection, scene-cut protection, repeating-pattern repair, and subtitle protection.
- **Auto Director (`Local CV`)** — Lightweight `160×90` analyzer running locally while playing (`0%` idle cost, zero cloud, zero LLM):
  - **`Auto Tune`** — Dynamically adapts your *active Look* (contrast, blacks, vibrance, warmth, ink lines, sharpen, clarity, denoise, deband) to each show's master + smooth EMA per-scene shadow lift, highlight protection & banding suppression — **never modifies your saved preset**.
  - **`Auto AI`** — Classifies `Soft Anime`, `Classic Anime`, `Modern Anime`, `Live Action`, or `60fps Video` with hysteresis and selects matching runtime AI settings.
- **Full Cinema Grading & Compositor** — 9 built-in calibrated Looks, 33 sliders across 3 accordions (`AI & Lines`, `Light & Color`, `Film & Texture`), `.cube` 3D LUT support (`2³–65³` `sampler3D`), custom PNG/JPG/WebP texture overlays, `Hold RAW` blink button, A/B split compare wipe, per-site pinning, custom Look saving, and JSON backup/restore.
- **Safe & Lightweight** — Uses `requestVideoFrameCallback()` (0% idle GPU when paused), detects DRM (`video.mediaKeys`) cleanly, gracefully falls back to CSS filters on CORS-tainted streams, and preserves native controls & subtitles.

---

## Frame Pipeline Order

```mermaid
flowchart LR
  A["1. Raw Video (24 fps)"] --> B["2. AI Motion (FlyHighFG2 → 48–165 fps)"]
  B --> C["3. No Halos measure"]
  C --> D["4. AI Clarity (Fast / Daily / Best / GAN)"]
  D --> E["5. No Halos clamp"]
  E --> F["6. 2× Upscale (CNN or GAN)"]
  F --> G["7. Auto Director + Look + FX + LUT"]
  G --> H["8. Screen"]
```

---

## Install (Unpacked — Chrome / Brave / Edge)

1. Download or clone this repository:
   ```bash
   git clone https://github.com/ysh1318/CineGrade.git
   ```
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Turn **Developer mode** ON (top right).
4. Click **Load unpacked** and select the cloned `CineGrade` folder.
5. Pin **CineGrade** to your toolbar, open a non-DRM video (YouTube, anime sites, etc.), and click **Dock** (or press `Alt+Shift+S`) for the persistent Side Panel.

### Keyboard Shortcuts
| Shortcut | Action |
|---|---|
| `Alt+Shift+G` | Toggle CineGrade On / Off |
| `Alt+Shift+C` | Toggle A/B Split Compare |
| `Alt+Shift+S` | Open dockable Side Panel |

---

## Compatibility & Hardware Scaling

Only **`~5 MB` total** — every AI model, shader, and WebGPU/WASM runtime is bundled locally with **zero post-install downloads** (works 100% offline).

| Hardware Tier | Recommended Settings | Typical Output |
|---|---|---|
| **Integrated GPU** *(Intel Iris / AMD Radeon iGPU)* | `Fast` (`CNN-S`) + `No Halos` + `AI Motion: Off` *(auto-uses lighter `FlyHighFG2s` when enabled)* | Native res, crisp color & lines |
| **Mid-Range GPU** *(GTX / RTX 3050–4050)* | `Daily` (`CNN-M`) + `No Halos` + `Neural 2×` | `1080p · 48 fps` |
| **High-End / 120–165 Hz** *(RTX 4060 / 5050+)* | `Best` (`CNN-VL`) + `2× Upscale` + `No Halos` + `Auto Hz` *(or `GAN` + `Neural 2×`)* | Up to **`2880×2160 · 165 fps`** |

- **Tested live:** RTX 5050 Laptop (8 GB GDDR7), `1920×1200 @ 165 Hz` — hits **`2880×2160 · 165 fps`** (`Best + 2× + Auto Hz`), **`2560×1440 · 165 fps`** (`Daily + Auto Hz`, ~`64%` GPU), **`2560×1440 · 90 fps`** (`GAN + Auto Hz`, ~`98%` GPU), and **`2880×2160 · 48 fps`** (`GAN + 2× + Neural 2×`, `60°C`, `7%` CPU).
- **Requirements:** Chrome / Brave / Edge 121+ with WebGL2 (`EXT_color_buffer_half_float`/`float` for AI Clarity) and WebGPU (for AI Motion).
- **DRM streams:** Netflix, Prime Video, Disney+/Hotstar use hardware DRM that blocks pixel shaders in all browsers. CineGrade detects DRM automatically and stays out of the way.
- **Privacy:** 100% local processing, zero tracking or external servers. See [PRIVACY.md](PRIVACY.md).

---

## Project Layout

```text
CineGrade/
├── manifest.json              # MV3 config (v2.1.0), permissions, CSP, shortcuts
├── background/
│   └── service-worker.js      # Commands, host lookup & badge handler
├── shared/
│   └── config.js              # Defaults, slider schema & 9 built-in Looks
├── content/
│   ├── anime4k-cnn.js         # Verbatim MIT Anime4K v4.1 CNN/GAN weights
│   ├── auto-director.js       # Local 160×90 Show-DNA & live scene analyzer
│   ├── rife-engine.js         # FlyHighFG2 WebGPU neural frame gen bridge
│   ├── lut-parser.js          # .cube 3D LUT parser & packer
│   ├── shader-engine.js       # Multi-pass WebGL2 compositor + CSS fallback
│   └── content.js             # Video picker, live sync & HUD toast
├── studio/
│   ├── studio.css             # Dark studio UI & accessible sliders
│   └── studio.js              # Shared 3-tab controller (popup + side panel)
├── vendor/
│   ├── anime4k/               # MIT LICENSE + upstream Anime4K v4.1 GLSL
│   └── flyhigh/               # FlyHigh runtime, weights & license notices
├── popup/popup.html           # Toolbar popup entry
├── sidepanel/sidepanel.html   # Dockable side panel entry
├── icons/                     # 16×16, 48×48, 128×128 PNG icons
├── LICENSE                    # MIT (CineGrade code) + third-party notices
└── PRIVACY.md                 # Local-only privacy policy
```

---

## Credits & Licenses

| Component | Source | License |
|---|---|---|
| **CineGrade** code & UI | This repository | **MIT** ([LICENSE](LICENSE)) |
| **Anime4K v4.1** shaders & weights | [bloc97/Anime4K](https://github.com/bloc97/Anime4K) | **MIT** ([vendor/anime4k/LICENSE](vendor/anime4k/LICENSE)) |
| **Framegen** adapters / runtime | [MONZikWasTaken/Framegen](https://github.com/MONZikWasTaken/Framegen) / [FlyHigh](https://github.com/getflyhigh/flyhigh-engine) | **MIT / Apache-2.0** ([FRAMEGEN_MIT_LICENSE.txt](vendor/flyhigh/FRAMEGEN_MIT_LICENSE.txt)) |
| **FlyHighFG2 / FG2s** model weights | `vendor/flyhigh/flyhighfg2*.bin` | **CC BY-NC 4.0 — non-commercial use only** ([WEIGHTS_LICENSE.md](vendor/flyhigh/WEIGHTS_LICENSE.md)) |

> **Important:** Because the bundled `FlyHighFG2`/`FG2s` model weights are licensed under **CC BY-NC 4.0**, this repository is strictly for **personal, research, educational, and non-commercial open-source use**. Do not sell or monetize builds containing those weights without permission from the FlyHigh maintainers.
