# Contributing to CineGrade

PRs, bug reports, shader optimizations, and hardware benchmark logs are all welcome!

## Dev Setup (Zero Build Step)

CineGrade has **no bundler, no npm install, and no build step**.

1. Fork and clone the repo.
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Enable **Developer mode** → **Load unpacked** → select your clone.
4. Edit any file, click **Reload** on the extension card, and refresh your video tab.

## Code Guidelines

- **Manifest V3 clean:** Use `async/await` (avoid `.then()` chains), no `eval()` / `new Function()`, no inline scripts/handlers, no remote code or external fetches.
- **Keep it 100% local:** Do not introduce telemetry, analytics, API keys, or cloud calls.
- **Respect WebGL2 safety:**
  - Call `unbindExtraUnits()` before writing to any FBO (prevents ANGLE feedback loops).
  - Keep `UNPACK_FLIP_Y_WEBGL = true` for `<video>`/images and `false` for `texImage3D` LUT uploads.
  - Keep `desynchronized: false` on the WebGL2 context (avoids hybrid-GPU tearing/flicker).
- **Respect third-party licenses:** Never delete or alter files in `vendor/anime4k/` or `vendor/flyhigh/` license notices. Do not commit proprietary or unlicensed model weights.
- **No copyrighted media frames** in PRs or `docs/` — UI-only screenshots or original/CC0 test footage only.

## Quick Verification Before Opening a PR

Run syntax checks across all extension scripts:

```powershell
Get-ChildItem -Filter "*.js" -Recurse | Where-Object { $_.FullName -notmatch 'vendor\\flyhigh' } | ForEach-Object { node --check $_.FullName }
```

In your PR description, please include:
- GPU / browser / OS tested on
- Resolution & FPS before/after (if touching shaders or frame generation)
- A note if your change touches permissions, CSP, or `vendor/`
