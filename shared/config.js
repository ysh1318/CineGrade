/* CineGrade shared configuration, parameter schema, and calibrated presets. */
(() => {
  if (globalThis.CINEGRADE_CONFIG) return;

  const DEFAULT_PARAMS = Object.freeze({
    // Tone
    exposure: 0,      // EV stops: -2.0 .. 2.0
    contrast: 0,      // S-curve contrast: -1.0 .. 1.0
    highlights: 0,    // -1.0 .. 1.0
    shadows: 0,       // -1.0 .. 1.0
    whites: 0,        // -0.5 .. 0.5
    blacks: 0,        // -0.5 .. 0.5
    gamma: 1.0,       // 0.5 .. 2.0

    // Color
    temperature: 0,   // -1.0 (cool) .. 1.0 (warm)
    tint: 0,          // -1.0 (green) .. 1.0 (magenta)
    saturation: 1.0,  // 0.0 .. 2.0
    vibrance: 0,      // -1.0 .. 1.0

    // Split Toning
    shadowHue: 205,   // 0 .. 360
    shadowSat: 0,     // 0 .. 1.0
    highlightHue: 36, // 0 .. 360
    highlightSat: 0,  // 0 .. 1.0
    splitBalance: 0,  // -1.0 .. 1.0

    // Detail & Effects
    sharpen: 0,       // 0 .. 2.0 (CAS-style adaptive sharpening)
    denoise: 0,       // 0 .. 1.0 (edge-preserving smooth)
    deband: 0,        // 0 .. 1.0 (anti-banding + dither)
    halation: 0,      // 0 .. 1.0 (red-amber film highlight bleed)
    bloom: 0,         // 0 .. 1.0 (soft specular glow)
    vignette: 0,      // 0 .. 1.0
    filmGrain: 0,     // 0 .. 1.0 (luminance-weighted animated grain)
    letterbox: 0,     // 0 .. 1.0 (0 = off, 1 = 2.39:1 cinemascope)

    // Anime4K v4.0/v4.1 Mode A Neural & GAN Pipeline (MIT bloc97) + God-Rays (v1.4)
    cnnMode: 0,             // 0=Off, 1=CNN-S, 2=CNN-M, 3=CNN-VL, 4=GAN-UUL (v4.1)
    cnnStrength: 0.8,       // 0 .. 1.0 (blend raw -> neural restored)
    clampHighlights: true,  // Anime4K_Clamp_Highlights (anti-ringing 5x5 local max clamp)
    upscaleX2: false,       // 2x neural super-res (Anime4K or ArtCNN C4F32 / DN)
    upscalerMode: 0,        // 0=Anime4K, 1=ArtCNN C4F32, 2=ArtCNN C4F32 DN (denoise)
    antiShimmer: 0,         // 0..1 temporal anti-boil / line stabilization for classic anime
    motionMode: 0,          // 0=Off, 1=Neural 2x (FlyHighFG2 WebGPU), 2=Auto Hz (up to display refresh)
    smoothMotion: false,    // Legacy optical-flow flag kept for old profile compatibility
    autoTune: false,        // Auto Director: adapts current Look to show DNA + live scenes
    autoAi: false,          // Auto Director: auto-picks AI Clarity, 2x & Motion per show
    godRays: 0,             // 0 .. 1.0 (volumetric diagonal sunlight shafts)
    godRayPos: 0.12,        // 0 .. 1.0 (top-edge sun origin X)

    // Anime Line & Compositor Layers (v1.1)
    lineDarken: 0,    // 0 .. 1.0 (ink ridge darkening)
    lineThin: 0,      // 0 .. 1.0 (Osher-Rudin shock filter line restoration)
    clarity: 0,       // -1.0 .. 1.0 (true DoG local depth contrast)
    atmosphere: 0,    // 0 .. 1.0 (sunlit light wrap + depth haze)
    paperTexture: 0,  // 0 .. 1.0 (procedural fibrous cel/genga paper layer)
    chromaFringe: 0,  // 0 .. 1.0 (subtle theatrical edge dispersion)

    // Custom Image Texture Layer Injection (PNG / JPG / WebP)
    textureEnabled: false,
    textureOpacity: 0.3,
    textureBlend: 0,  // 0=Soft Light, 1=Overlay, 2=Screen, 3=Multiply
    textureScale: 1.0,

    // 3D LUT
    lutEnabled: false,
    lutId: '',
    lutStrength: 1.0,

    // Compare wipe
    compareEnabled: false,
    compareSplit: 50
  });

  const BUILTIN_PRESETS = Object.freeze([
    {
      id: 'neutral',
      name: 'Clean Bypass',
      tag: 'Original',
      swatches: ['#334155', '#64748b', '#94a3b8'],
      description: 'Zero adjustments — raw decoded video.',
      params: { ...DEFAULT_PARAMS }
    },
    {
      id: 'anime_crisp',
      name: 'Anime Crisp',
      tag: 'CNN-S',
      swatches: ['#0ea5e9', '#38bdf8', '#f8fafc'],
      description: 'Anime4K CNN-S neural restore, crisp ink lines, deband & clean vibrance.',
      params: {
        ...DEFAULT_PARAMS,
        cnnMode: 1,
        cnnStrength: 0.78,
        contrast: 0.14,
        highlights: -0.06,
        shadows: 0.08,
        blacks: -0.04,
        gamma: 0.98,
        vibrance: 0.14,
        saturation: 1.03,
        sharpen: 0.08,
        denoise: 0.14,
        deband: 0.40,
        lineDarken: 0.08,
        lineThin: 0.0,
        clarity: 0.14,
        paperTexture: 0.03
      }
    },
    {
      id: 'monster_35mm',
      name: 'Cel Remaster',
      tag: 'CNN-M',
      swatches: ['#1e293b', '#78716c', '#e7d5b8'],
      description: 'Faithful 2000s remaster: CNN-M restore, crisp ink, subtle genga paper & natural color.',
      params: {
        ...DEFAULT_PARAMS,
        cnnMode: 2,
        cnnStrength: 0.85,
        godRays: 0,
        godRayPos: 0.08,
        exposure: 0,
        contrast: 0.12,
        highlights: -0.08,
        shadows: 0.06,
        blacks: -0.02,
        gamma: 1.0,
        temperature: 0.02,
        saturation: 1.02,
        vibrance: 0.12,
        shadowHue: 210,
        shadowSat: 0.04,
        highlightHue: 38,
        highlightSat: 0.04,
        sharpen: 0.06,
        denoise: 0.14,
        deband: 0.42,
        lineDarken: 0.10,
        lineThin: 0.04,
        clarity: 0.14,
        atmosphere: 0.06,
        paperTexture: 0.08,
        halation: 0.08,
        vignette: 0.1,
        filmGrain: 0.12
      }
    },
    {
      id: 'ufotable_hd',
      name: 'Theatrical HD',
      tag: 'CNN-M',
      swatches: ['#0f172a', '#06b6d4', '#f59e0b'],
      description: 'Clean theatrical polish: CNN-M restore, balanced depth clarity & neutral whites.',
      params: {
        ...DEFAULT_PARAMS,
        cnnMode: 2,
        cnnStrength: 0.85,
        godRays: 0.1,
        godRayPos: 0.14,
        contrast: 0.12,
        highlights: -0.08,
        shadows: 0.04,
        blacks: -0.02,
        temperature: 0,
        vibrance: 0.12,
        saturation: 1.02,
        shadowHue: 205,
        shadowSat: 0.06,
        highlightHue: 36,
        highlightSat: 0.05,
        sharpen: 0.08,
        denoise: 0.1,
        deband: 0.36,
        lineDarken: 0.08,
        lineThin: 0.0,
        clarity: 0.16,
        atmosphere: 0.12,
        bloom: 0.1,
        halation: 0.08,
        chromaFringe: 0.12,
        vignette: 0.08
      }
    },
    {
      id: 'anime_vibrant',
      name: 'Shinkai Glow',
      tag: 'CNN-S',
      swatches: ['#0284c7', '#fb923c', '#fde68a'],
      description: 'Luminous skies, gentle golden rays, cool shadow depth & soft highlight bloom.',
      params: {
        ...DEFAULT_PARAMS,
        cnnMode: 1,
        cnnStrength: 0.78,
        godRays: 0.22,
        godRayPos: 0.12,
        exposure: 0.04,
        contrast: 0.12,
        highlights: -0.04,
        shadows: 0.08,
        whites: 0.02,
        temperature: 0.02,
        vibrance: 0.10,
        saturation: 1.0,
        shadowHue: 212,
        shadowSat: 0.08,
        highlightHue: 40,
        highlightSat: 0.07,
        splitBalance: 0.1,
        sharpen: 0.08,
        deband: 0.38,
        lineDarken: 0.08,
        lineThin: 0.0,
        clarity: 0.14,
        atmosphere: 0.18,
        paperTexture: 0.08,
        chromaFringe: 0.12,
        bloom: 0.16,
        halation: 0.08
      }
    },
    {
      id: 'cinema_teal',
      name: 'Teal & Amber',
      tag: 'Cinema',
      swatches: ['#0f766e', '#d97706', '#fef3c7'],
      description: 'Refined theatrical split-tone with natural skin tones and filmic contrast.',
      params: {
        ...DEFAULT_PARAMS,
        contrast: 0.16,
        highlights: -0.1,
        shadows: -0.02,
        blacks: -0.02,
        whites: 0.02,
        temperature: 0.03,
        saturation: 1.02,
        vibrance: 0.1,
        shadowHue: 194,
        shadowSat: 0.16,
        highlightHue: 34,
        highlightSat: 0.14,
        splitBalance: -0.05,
        sharpen: 0.18,
        deband: 0.25,
        halation: 0.08,
        bloom: 0.08,
        vignette: 0.16,
        filmGrain: 0.12
      }
    },
    {
      id: 'kodak_2383',
      name: 'Print 2383',
      tag: 'Film',
      swatches: ['#292524', '#b45309', '#f5e6c8'],
      description: 'Warm celluloid curve with lifted toe, red halation, and fine organic grain.',
      params: {
        ...DEFAULT_PARAMS,
        exposure: 0.04,
        contrast: 0.18,
        highlights: -0.14,
        shadows: 0.06,
        blacks: 0.045,
        whites: -0.04,
        gamma: 1.02,
        temperature: 0.08,
        tint: 0.02,
        saturation: 0.96,
        vibrance: 0.12,
        shadowHue: 220,
        shadowSat: 0.10,
        highlightHue: 38,
        highlightSat: 0.12,
        halation: 0.36,
        bloom: 0.14,
        vignette: 0.26,
        filmGrain: 0.28
      }
    },
    {
      id: 'neo_noir',
      name: 'Neo Noir',
      tag: 'Moody',
      swatches: ['#0f172a', '#475569', '#cbd5e1'],
      description: 'Deep dramatic shadows, restrained cool color, crisp grain and vignette.',
      params: {
        ...DEFAULT_PARAMS,
        exposure: -0.08,
        contrast: 0.42,
        highlights: 0.04,
        shadows: -0.22,
        blacks: -0.08,
        temperature: -0.12,
        saturation: 0.42,
        vibrance: 0.1,
        shadowHue: 215,
        shadowSat: 0.22,
        sharpen: 0.38,
        vignette: 0.48,
        filmGrain: 0.32
      }
    },
    {
      id: 'night_oled',
      name: 'Night Comfort',
      tag: 'Eye Care',
      swatches: ['#451a03', '#b45309', '#fed7aa'],
      description: 'Warmer low-fatigue viewing with lifted shadow detail and softened peaks.',
      params: {
        ...DEFAULT_PARAMS,
        exposure: -0.1,
        contrast: -0.08,
        highlights: -0.24,
        shadows: 0.22,
        whites: -0.12,
        gamma: 1.06,
        temperature: 0.24,
        tint: 0.02,
        saturation: 0.92,
        deband: 0.35
      }
    }
  ]);

  const DEFAULT_STATE = Object.freeze({
    enabled: true,
    engineMode: 'auto', // 'auto' | 'webgl2' | 'css'
    activePresetId: 'anime_crisp',
    params: { ...BUILTIN_PRESETS[1].params },
    customPresets: [],
    profilesByHost: {}, // { 'youtube.com': { enabled, presetId, params } }
    luts: [],           // [{ id, name, size, domainMin, domainMax, dataB64, createdAt }]
    textureLayer: null  // { name, dataUrl, width, height }
  });

  const STORAGE_KEY = 'cinegrade_state_v1';

  const SLIDER_SECTIONS = Object.freeze({
    anime: [
      {
        title: 'Neural Restore & Lighting',
        controls: [
          { key: 'cnnStrength', label: 'Anime4K CNN Strength', min: 0, max: 1, step: 0.02, def: 0.8, fmt: 'pct' },
          { key: 'godRays', label: 'Sunlit God-Rays', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'godRayPos', label: 'Sun Origin (L → R)', min: 0, max: 1, step: 0.01, def: 0.12, fmt: 'pct' }
        ]
      },
      {
        title: 'Animation Line Engine',
        controls: [
          { key: 'lineThin', label: 'Ink Line Restore (Shock)', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'lineDarken', label: 'Ink Line Darken', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'clarity', label: 'Depth Clarity (DoG)', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' }
        ]
      },
      {
        title: 'Studio Compositor Layers',
        controls: [
          { key: 'atmosphere', label: 'Sunlit Light Wrap', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'paperTexture', label: 'Genga Paper Texture', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'chromaFringe', label: 'Optical Edge Fringe', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' }
        ]
      }
    ],
    grade: [
      {
        title: 'Tone',
        controls: [
          { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.02, def: 0, fmt: 'ev' },
          { key: 'contrast', label: 'Contrast', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' },
          { key: 'highlights', label: 'Highlights', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' },
          { key: 'shadows', label: 'Shadows', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' },
          { key: 'whites', label: 'Whites', min: -0.5, max: 0.5, step: 0.01, def: 0, fmt: 'pctSigned2' },
          { key: 'blacks', label: 'Blacks', min: -0.5, max: 0.5, step: 0.01, def: 0, fmt: 'pctSigned2' },
          { key: 'gamma', label: 'Gamma', min: 0.5, max: 2.0, step: 0.01, def: 1.0, fmt: 'dec2' }
        ]
      },
      {
        title: 'Color',
        controls: [
          { key: 'temperature', label: 'Temperature', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' },
          { key: 'tint', label: 'Tint', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' },
          { key: 'saturation', label: 'Saturation', min: 0, max: 2, step: 0.02, def: 1.0, fmt: 'dec2' },
          { key: 'vibrance', label: 'Vibrance', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' }
        ]
      },
      {
        title: 'Split Toning',
        controls: [
          { key: 'shadowHue', label: 'Shadow Hue', min: 0, max: 360, step: 1, def: 205, fmt: 'deg' },
          { key: 'shadowSat', label: 'Shadow Tint', min: 0, max: 1, step: 0.01, def: 0, fmt: 'pct' },
          { key: 'highlightHue', label: 'Highlight Hue', min: 0, max: 360, step: 1, def: 36, fmt: 'deg' },
          { key: 'highlightSat', label: 'Highlight Tint', min: 0, max: 1, step: 0.01, def: 0, fmt: 'pct' },
          { key: 'splitBalance', label: 'Balance', min: -1, max: 1, step: 0.02, def: 0, fmt: 'pctSigned' }
        ]
      }
    ],
    fx: [
      {
        title: 'Detail & Cleanup',
        controls: [
          { key: 'sharpen', label: 'CAS Sharpen', min: 0, max: 2, step: 0.02, def: 0, fmt: 'pct50' },
          { key: 'denoise', label: 'Edge Denoise', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'deband', label: 'Deband + Dither', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'antiShimmer', label: 'Anti-Shimmer', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' }
        ]
      },
      {
        title: 'Film & Optics',
        controls: [
          { key: 'halation', label: 'Halation', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'bloom', label: 'Bloom', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'vignette', label: 'Vignette', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'filmGrain', label: 'Film Grain', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' },
          { key: 'letterbox', label: '2.39:1 Bars', min: 0, max: 1, step: 0.02, def: 0, fmt: 'pct' }
        ]
      }
    ]
  });

  function formatParam(val, fmt) {
    const n = Number(val);
    if (Number.isNaN(n)) return '0';
    switch (fmt) {
      case 'ev':
        return `${n >= 0 ? '+' : ''}${n.toFixed(2)} EV`;
      case 'pctSigned':
        return `${n >= 0 ? '+' : ''}${Math.round(n * 100)}`;
      case 'pctSigned2':
        return `${n >= 0 ? '+' : ''}${Math.round(n * 200)}`;
      case 'pct':
        return `${Math.round(n * 100)}%`;
      case 'pct50':
        return `${Math.round(n * 100)}%`;
      case 'deg':
        return `${Math.round(n)}°`;
      case 'dec2':
      default:
        return n.toFixed(2);
    }
  }

  function sanitizeParams(raw) {
    const out = { ...DEFAULT_PARAMS };
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(DEFAULT_PARAMS)) {
      if (key in raw) {
        const def = DEFAULT_PARAMS[key];
        if (typeof def === 'boolean') out[key] = Boolean(raw[key]);
        else if (typeof def === 'string') out[key] = String(raw[key] || '');
        else {
          const num = Number(raw[key]);
          out[key] = Number.isFinite(num) ? num : def;
        }
      }
    }
    return out;
  }

  globalThis.CINEGRADE_CONFIG = Object.freeze({
    STORAGE_KEY,
    DEFAULT_PARAMS,
    BUILTIN_PRESETS,
    DEFAULT_STATE,
    SLIDER_SECTIONS,
    formatParam,
    sanitizeParams
  });
})();
