# Privacy Policy — CineGrade

**CineGrade runs 100% locally on your device.**

- **No data collection:** CineGrade does not collect, track, store externally, or transmit any personal information, browsing history, video URLs, or video frames.
- **No servers or external requests:** All WebGL2 shaders, Anime4K v4.1 weights, FlyHighFG2 WebGPU frame generation models, `.cube` 3D LUTs, custom textures, and Auto Director analysis run entirely inside your browser on your GPU/CPU.
- **Local storage only:** Your settings, custom looks, per-site profiles, imported `.cube` LUTs, and optional texture overlays are stored exclusively in `chrome.storage.local` on your machine and never leave your browser.
- **Permissions used:**
  - `storage` — saves your presets, per-site pins, and imported LUTs locally.
  - `tabs` / `activeTab` — detects the active tab's hostname for per-site profiles and communicates with the embedded video frame.
  - `scripting` — attaches CineGrade to active video tabs (including cross-origin embed iframes) without requiring manual page reloads.
  - `sidePanel` — provides the dockable CineGrade Studio side panel.
