/* CineGrade v2.1.0 — Auto Director (100% Local Show-DNA & Live Scene Analyzer).
 *
 * Samples a tiny 160x90 thumbnail every ~650 ms while playing (0% cost when paused/off).
 * Never mutates the user's saved preset; outputs gentle, EMA-smoothed render-time offsets
 * tailored to EACH show's actual contrast, saturation, sharpness, warmth, banding & noise,
 * plus smooth per-scene shadow lift, highlight protection & dynamic debanding.
 */
(() => {
  if (globalThis.CINEGRADE_AUTO) return;

  const SAMPLE_W = 160;
  const SAMPLE_H = 90;
  const SAMPLE_INTERVAL_MS = 650;
  const SHOW_EMA_ALPHA = 0.08;   // Slow baseline lock (~8-12s memory of the show's DNA)
  const SCENE_EMA_ALPHA = 0.16;  // Smooth scene fade (~2-3s, zero pumping/flicker)
  const SHOW_SWITCH_STREAK = 5;  // Consecutive votes required to change show classification

  const PARAM_LIMITS = Object.freeze({
    contrast:     [-1, 1],
    highlights:   [-1, 1],
    shadows:      [-1, 1],
    blacks:       [-0.5, 0.5],
    temperature:  [-1, 1],
    vibrance:     [-1, 1],
    sharpen:      [0, 2],
    denoise:      [0, 1],
    deband:       [0, 1],
    bloom:        [0, 1],
    vignette:     [0, 1],
    lineDarken:   [0, 1],
    lineThin:     [0, 1],
    clarity:      [-1, 1],
    paperTexture: [0, 1]
  });

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function analyzeRgba(data, w, h) {
    const total = w * h;
    const hist = new Uint32Array(256);
    const luma = new Float32Array(total);
    let sumL = 0;
    let sumSat = 0;
    let sumR = 0;
    let sumB = 0;
    let clipHigh = 0;
    let crushLow = 0;

    for (let i = 0; i < total; i++) {
      const o = i * 4;
      const r = data[o] / 255;
      const g = data[o + 1] / 255;
      const b = data[o + 2] / 255;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      luma[i] = l;
      sumL += l;
      sumR += r;
      sumB += b;

      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      sumSat += mx - mn;

      const bin = Math.min(255, Math.max(0, (l * 255) | 0));
      hist[bin]++;
      if (l > 0.94) clipHigh++;
      if (l < 0.05) crushLow++;
    }

    const q = (pct) => {
      const target = total * pct;
      let acc = 0;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (acc >= target) return i / 255;
      }
      return 1;
    };

    const p05 = q(0.05);
    const p50 = q(0.50);
    const p95 = q(0.95);
    const contrastSpan = Math.max(0, p95 - p05);
    const meanLuma = sumL / total;
    const meanSat = sumSat / total;
    const warmBias = (sumR - sumB) / total;

    // Spatial flatness, ink edges, sharpness & flat-region noise estimate
    let pairs = 0;
    let flatCount = 0;
    let edgeCount = 0;
    let darkInkEdges = 0;
    let edgeGradSum = 0;
    let noiseSum = 0;
    let noiseCount = 0;

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        const c = luma[idx];
        const dx = Math.abs(luma[idx + 1] - luma[idx - 1]);
        const dy = Math.abs(luma[idx + w] - luma[idx - w]);
        const grad = dx + dy;
        pairs++;

        if (grad < 0.025) {
          flatCount++;
          noiseSum += grad;
          noiseCount++;
        } else if (grad > 0.16) {
          edgeCount++;
          edgeGradSum += grad;
          const minN = Math.min(c, luma[idx - 1], luma[idx + 1], luma[idx - w], luma[idx + w]);
          if (minN < 0.34) darkInkEdges++;
        }
      }
    }

    const flatFrac = pairs ? flatCount / pairs : 0;
    const edgeFrac = pairs ? edgeCount / pairs : 0;
    const darkInkRatio = edgeCount ? darkInkEdges / edgeCount : 0;
    const sharpness = edgeCount ? edgeGradSum / edgeCount : 0;
    const noiseFloor = noiseCount ? noiseSum / noiseCount : 0;

    const isCreditsOrFade = (meanLuma < 0.055 || meanLuma > 0.94 || contrastSpan < 0.13);

    return {
      meanLuma,
      p05,
      p50,
      p95,
      contrastSpan,
      clipHigh: clipHigh / total,
      crushLow: crushLow / total,
      meanSat,
      warmBias,
      flatFrac,
      edgeFrac,
      darkInkRatio,
      sharpness,
      noiseFloor,
      isCreditsOrFade
    };
  }

  function classifyShot(dna, vw, vh, fps) {
    // Anime exhibits flat painted regions and/or crisp dark ink outlines
    // (2000s film-transferred anime like Monster has grainier flats, so strong
    // sharp dark ink edges should still qualify instead of falling back to Live Action).
    const strongInk =
      dna.darkInkRatio > 0.50 && dna.sharpness >= 0.28 && dna.noiseFloor < 0.017;
    const animeScore =
      (dna.flatFrac > 0.56 ? 1 : dna.flatFrac > 0.44 ? 0.5 : 0) +
      (strongInk ? 1.5 : dna.darkInkRatio > 0.42 ? 1 : dna.darkInkRatio > 0.30 ? 0.5 : 0) +
      (dna.noiseFloor < 0.011 ? 0.5 : 0);

    const isAnime = animeScore >= 1.45;
    const minEdge = Math.min(vw || 0, vh || 0);
    const highFps = fps >= 50;

    if (!isAnime) {
      return highFps ? 'live_60' : 'live_action';
    }
    if (minEdge > 0 && minEdge <= 780) return 'anime_soft';
    if (dna.sharpness < 0.28 && dna.edgeFrac > 0.04) return 'anime_soft';
    if (dna.meanSat < 0.21 || dna.contrastSpan < 0.66) return 'anime_classic';
    return 'anime_modern';
  }

  function labelForType(type) {
    switch (type) {
      case 'anime_soft':    return 'Soft Anime';
      case 'anime_classic': return 'Classic Anime';
      case 'anime_modern':  return 'Modern Anime';
      case 'live_60':       return '60fps Video';
      case 'live_action':   return 'Live Action';
      default:              return 'Analyzing…';
    }
  }

  function recommendAi(type, vw, vh, fps) {
    const canUpscale = Math.max(vw || 0, vh || 0) > 0 && Math.max(vw || 0, vh || 0) <= 1440;
    const highFps = fps >= 50;
    switch (type) {
      case 'anime_soft':
        return { cnnMode: 4, upscaleX2: canUpscale, motionMode: highFps ? 0 : 1, clampHighlights: true };
      case 'anime_classic':
        return { cnnMode: 3, upscaleX2: canUpscale, motionMode: highFps ? 0 : 1, clampHighlights: true };
      case 'anime_modern':
        return { cnnMode: 3, upscaleX2: canUpscale, motionMode: highFps ? 0 : 2, clampHighlights: true };
      case 'live_60':
        return { cnnMode: 0, upscaleX2: false, motionMode: 0, clampHighlights: true };
      case 'live_action':
        return { cnnMode: 0, upscaleX2: false, motionMode: 0, clampHighlights: true };
      default:
        return null;
    }
  }

  // Computes gentle adaptive offsets combining Show DNA (long-term) + Live Scene (short-term)
  function computeTargetOffsets(dna, scene, showType) {
    const isAnime = showType.startsWith('anime');
    const out = {
      contrast: 0,
      highlights: 0,
      shadows: 0,
      blacks: 0,
      temperature: 0,
      vibrance: 0,
      sharpen: 0,
      denoise: 0,
      deband: 0,
      bloom: 0,
      vignette: 0,
      lineDarken: 0,
      lineThin: 0,
      clarity: 0,
      paperTexture: 0
    };

    // --- 1. Core Show-DNA Calibration (shapes your chosen Look to THIS show) ---
    if (dna.contrastSpan < 0.62) {
      // Washed-out / flat transfer -> gently deepen contrast & anchor blacks
      const k = clamp((0.62 - dna.contrastSpan) / 0.25, 0, 1);
      out.contrast += k * 0.14;
      out.blacks -= k * 0.04;
    } else if (dna.contrastSpan > 0.86) {
      // Already ultra-punchy master -> slightly relax contrast to keep detail
      const k = clamp((dna.contrastSpan - 0.86) / 0.14, 0, 1);
      out.contrast -= k * 0.07;
    }

    // Balance vibrance relative to the show's natural palette
    if (dna.meanSat < 0.20) {
      out.vibrance += clamp((0.20 - dna.meanSat) / 0.14, 0, 1) * (isAnime ? 0.14 : 0.08);
    } else if (dna.meanSat > 0.34) {
      out.vibrance -= clamp((dna.meanSat - 0.34) / 0.18, 0, 1) * 0.10;
    }

    // Mild color-cast guard (leaves intentional grading intact while curbing extreme orange/blue)
    if (Math.abs(dna.warmBias) > 0.11) {
      out.temperature -= clamp((Math.abs(dna.warmBias) - 0.11) / 0.15, 0, 1) * Math.sign(dna.warmBias) * 0.05;
    }

    // Subtle anime restoration polish (neural AI handles line sharpening — avoids stair-stepping!)
    if (isAnime && dna.sharpness < 0.38) {
      const soft = clamp((0.38 - dna.sharpness) / 0.16, 0, 1);
      out.lineThin += soft * 0.05;
      out.lineDarken += soft * 0.06;
      out.sharpen += soft * 0.04;
      out.clarity += soft * 0.06;
    }

    // Classic/soft anime film life: subtle paper grain & open crushed shadows under dark overhangs
    if (showType === 'anime_classic' || showType === 'anime_soft') {
      out.paperTexture += 0.03;
      if (dna.p05 < 0.09) {
        out.shadows += clamp((0.09 - dna.p05) / 0.09, 0, 1) * 0.08;
      }
    }

    // Noise/compression floor from flat areas
    if (dna.noiseFloor > 0.0065) {
      const n = clamp((dna.noiseFloor - 0.0065) / 0.009, 0, 1);
      out.denoise += n * 0.16;
      out.deband += n * 0.18;
    }

    // --- 2. Live Scene-Adaptive Balancing (gentle real-time polish) ---
    if (scene.meanLuma < 0.26) {
      // Dark hallway / night scene: reveal shadows, ease vignette, stop banding
      const d = clamp((0.26 - scene.meanLuma) / 0.18, 0, 1);
      out.shadows += d * 0.16;
      out.vignette -= d * 0.16;
      out.deband += d * 0.16;
    }
    if (scene.p95 > 0.87 || scene.clipHigh > 0.07) {
      // Bright sky / explosion / snow: protect whites & ease bloom
      const h = clamp(Math.max((scene.p95 - 0.87) / 0.12, scene.clipHigh / 0.20), 0, 1);
      out.highlights -= h * 0.16;
      out.bloom -= h * 0.10;
    }
    if (scene.noiseFloor > 0.008) {
      const ns = clamp((scene.noiseFloor - 0.008) / 0.01, 0, 1);
      out.denoise += ns * 0.10;
    }

    return out;
  }

  function mergeAutoOffsets(baseParams, offsets) {
    if (!offsets) return baseParams;
    const out = { ...baseParams };
    for (const [k, delta] of Object.entries(offsets)) {
      if (!delta || !(k in PARAM_LIMITS)) continue;
      const [lo, hi] = PARAM_LIMITS[k];
      out[k] = clamp((Number(baseParams[k]) || 0) + delta, lo, hi);
    }
    return out;
  }

  function formatSummary(showType, offsets) {
    const label = labelForType(showType);
    if (!offsets) return label;
    const picks = [
      ['contrast', 'Con'],
      ['shadows', 'Shd'],
      ['highlights', 'Hi'],
      ['vibrance', 'Vib'],
      ['lineThin', 'Ink'],
      ['deband', 'Deb'],
      ['denoise', 'Dnr']
    ];
    const parts = [];
    for (const [k, short] of picks) {
      const v = offsets[k] || 0;
      const pct = Math.round(v * 100);
      if (Math.abs(pct) >= 3) parts.push(`${short} ${pct > 0 ? '+' : ''}${pct}`);
      if (parts.length >= 3) break;
    }
    return parts.length ? `${label} · ${parts.join(' · ')}` : `${label} · Balanced`;
  }

  class AutoDirector {
    constructor(video, onUpdate) {
      this.video = video;
      this.onUpdate = onUpdate || (() => {});
      this.canvas = null;
      this.ctx = null;
      this.timer = 0;
      this.active = false;
      this.corsBlocked = false;
      this.samples = 0;
      this.dna = null;
      this.smoothedOffsets = null;
      this.showType = '';
      this.candidateType = '';
      this.candidateStreak = 0;
      this.estimatedFps = 24;
      this.lastInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
    }

    ensureCanvas() {
      if (!this.canvas) {
        const c = document.createElement('canvas');
        c.width = SAMPLE_W;
        c.height = SAMPLE_H;
        this.canvas = c;
        this.ctx = c.getContext('2d', { willReadFrequently: true, alpha: false });
      }
    }

    setEstimatedFps(fps) {
      if (Number.isFinite(fps) && fps >= 10 && fps <= 240) {
        this.estimatedFps = fps;
      }
    }

    reset() {
      this.samples = 0;
      this.dna = null;
      this.smoothedOffsets = null;
      this.showType = '';
      this.candidateType = '';
      this.candidateStreak = 0;
      this.corsBlocked = false;
      this.lastInfo = { active: this.active, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
    }

    step() {
      if (!this.active || !this.video || this.video.paused || this.video.ended || this.video.readyState < 2) return;
      if (this.corsBlocked || !this.video.videoWidth || !this.video.videoHeight) return;

      this.ensureCanvas();
      let pixels;
      try {
        this.ctx.drawImage(this.video, 0, 0, SAMPLE_W, SAMPLE_H);
        pixels = this.ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
      } catch {
        // Cross-origin stream blocks 2D readback — fail honestly & stop polling
        this.corsBlocked = true;
        this.lastInfo = {
          active: false,
          showType: '',
          label: 'CORS Limited',
          summary: 'Auto Director unavailable on CORS stream',
          offsets: null,
          aiRec: null,
          corsBlocked: true
        };
        this.onUpdate(this.lastInfo);
        this.stop();
        return;
      }

      const scene = analyzeRgba(pixels, SAMPLE_W, SAMPLE_H);
      if (scene.isCreditsOrFade && this.dna) return; // Freeze during black fades/credits

      this.samples++;
      if (!this.dna) {
        this.dna = { ...scene };
      } else {
        // Faster warm-up on first 6 samples so show locks within ~3-4s, then slow stable EMA
        const alpha = this.samples <= 6 ? 0.35 : SHOW_EMA_ALPHA;
        for (const k of Object.keys(scene)) {
          if (typeof scene[k] === 'number') {
            this.dna[k] = lerp(this.dna[k], scene[k], alpha);
          }
        }
      }

      // Hysteresis-protected show type detection
      const rawType = classifyShot(this.dna, this.video.videoWidth, this.video.videoHeight, this.estimatedFps);
      if (!this.showType) {
        this.showType = rawType;
      } else if (rawType === this.showType) {
        this.candidateType = '';
        this.candidateStreak = 0;
      } else if (rawType === this.candidateType) {
        this.candidateStreak++;
        if (this.candidateStreak >= SHOW_SWITCH_STREAK) {
          this.showType = rawType;
          this.candidateStreak = 0;
        }
      } else {
        this.candidateType = rawType;
        this.candidateStreak = 1;
      }

      const target = computeTargetOffsets(this.dna, scene, this.showType);
      if (!this.smoothedOffsets) {
        this.smoothedOffsets = { ...target };
      } else {
        for (const k of Object.keys(target)) {
          this.smoothedOffsets[k] = lerp(this.smoothedOffsets[k], target[k], SCENE_EMA_ALPHA);
        }
      }

      const aiRec = recommendAi(this.showType, this.video.videoWidth, this.video.videoHeight, this.estimatedFps);
      this.lastInfo = {
        active: true,
        showType: this.showType,
        label: labelForType(this.showType),
        summary: formatSummary(this.showType, this.smoothedOffsets),
        offsets: { ...this.smoothedOffsets },
        aiRec,
        corsBlocked: false
      };
      this.onUpdate(this.lastInfo);
    }

    start() {
      if (this.active || this.corsBlocked) return;
      this.active = true;
      this.step();
      this.timer = setInterval(() => this.step(), SAMPLE_INTERVAL_MS);
    }

    stop() {
      this.active = false;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = 0;
      }
    }

    destroy() {
      this.stop();
      this.canvas = null;
      this.ctx = null;
      this.dna = null;
      this.smoothedOffsets = null;
    }
  }

  globalThis.CINEGRADE_AUTO = Object.freeze({
    AutoDirector,
    analyzeRgba,
    classifyShot,
    computeTargetOffsets,
    mergeAutoOffsets,
    recommendAi,
    formatSummary
  });
})();
