/* CineGrade v2.0 — Real Neural Frame Generation via FlyHighFG2 (WebGPU + WGSL).
 * Uses Apache-2.0 FlyHigh runtime & CC BY-NC 4.0 FlyHighFG2/FG2s weights (personal/non-commercial use).
 * See vendor/flyhigh/WEIGHTS_LICENSE.md and vendor/flyhigh/FRAMEGEN_MIT_LICENSE.txt.
 */
(() => {
  if (globalThis.CINEGRADE_RIFE) return;

  const INPUT_SLOTS = 12;
  const OUTPUT_SLOTS = 8;
  const MAX_INPUTS = 24;
  const MAX_OUTPUTS = 20;
  const OUTPUT_HOLD_MS = 250;
  const SCENE_CUT = 90 / 765;
  const HELD_FRAMES = { mean: 2.5 / 765, max: 45 / 765 };
  const MAX_OUT_EDGE = 1920; // Matches display (1920x1200) & Anime4K GAN maxEdge

  function isIntegratedGpu(name) {
    return /intel|iris|uhd|graphics 6|vega|radeon(\(tm\))? (\d{3,4}[ms]\b|graphics)|apu/i.test(name) &&
      !/nvidia|geforce|rtx|gtx|radeon rx|gen-12hp|xe-?2?-?hpg|arc(\(tm\))? [ab]\d/i.test(name);
  }

  async function fetchArrayBuffer(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed loading ${url} (HTTP ${res.status})`);
    return await res.arrayBuffer();
  }

  async function fetchText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed loading ${url} (HTTP ${res.status})`);
    return await res.text();
  }

  // Shared singleton backend per frame so toggling/re-seeking doesn't reload WASM/weights.
  let backendPromise = null;
  let sharedBackend = null;

  async function getSharedBackend() {
    if (sharedBackend && !sharedBackend.freed) return sharedBackend;
    if (backendPromise) return await backendPromise;

    backendPromise = (async () => {
      if (!navigator.gpu) {
        throw new Error('WebGPU unavailable in this browser');
      }
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) {
        throw new Error('No WebGPU GPU adapter found');
      }
      const info = adapter.info || {};
      const gpuName = info.description || [info.vendor, info.architecture].filter(Boolean).join(' ') || 'GPU';

      const base = chrome.runtime.getURL('vendor/flyhigh');
      const [mod, adapters] = await Promise.all([
        import(`${base}/flyhigh_web.js`),
        import(`${base}/adapters.js`)
      ]);

      try {
        await mod.default();
      } catch (err) {
        const msg = err?.message || String(err);
        const wrapped = new Error(`WASM blocked on this page: ${msg}`);
        wrapped.wasmBlocked = true;
        throw wrapped;
      }

      const engine = await mod.FhEngine.create({});
      const device = engine.device();
      const engInfo = engine.info();
      const integrated = isIntegratedGpu(gpuName);
      const modelId = integrated ? 'fg2s' : 'fg2';
      const files = modelId === 'fg2s'
        ? { w: 'flyhighfg2s.bin', m: 'flyhighfg2s.json', g: 'graph2s.json' }
        : { w: 'flyhighfg2.bin', m: 'flyhighfg2.json', g: 'graph2.json' };

      const [weights, manifest, graph] = await Promise.all([
        fetchArrayBuffer(`${base}/${files.w}`),
        fetchText(`${base}/${files.m}`),
        fetchText(`${base}/${files.g}`)
      ]);
      const model = engine.loadModel(graph, manifest, new Uint8Array(weights));

      const backend = {
        freed: false,
        mod,
        adapters,
        engine,
        device,
        info: engInfo,
        gpuName,
        integrated,
        modelId,
        modelName: modelId === 'fg2s' ? 'FlyHighFG2s' : 'FlyHighFG2',
        model,
        nudge: new adapters.ReadbackNudge(device),
        warmedKernels: false
      };
      sharedBackend = backend;
      return backend;
    })();

    try {
      return await backendPromise;
    } catch (err) {
      backendPromise = null;
      throw err;
    }
  }

  class RifeEngine {
    constructor(video, callbacks = {}) {
      this.video = video;
      this.onPresented = callbacks.onPresented || (() => {});
      this.onRawFrame = callbacks.onRawFrame || (() => {});
      this.onStatus = callbacks.onStatus || (() => {});

      this.mode = 0; // 0=Off, 1=2x (48p), 2=Auto Hz (up to display refresh)
      this.status = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
      this.error = '';
      this.gpuName = '';
      this.modelName = '';
      this.factor = 1;
      this.fps = 0;
      this.active = false;
      this.epoch = 0;
      this.sourceGen = 0;

      this.backend = null;
      this.stream = null;
      this.source = null;
      this.presenter = null;
      this.pacer = null;
      this.costs = null;
      this.ticks = null;

      this.outCanvas = null;
      this.outW = 0;
      this.outH = 0;

      this.rvfcId = 0;
      this.prevSlot = -1;
      this.lastShownSource = -1;
      this.lastPts = null;
      this.sourceIntervalMs = 41.67;
      this.recent = [];
      this.outputSlots = [];
      this.frameTimes = [];
      this.lastRawPushTs = 0;
      this.initInFlight = false;
      this.pacerKey = '';
      this.warmedUp = false;
      this.rawPushInterval = 0;
      this.presentedCount = 0;
    }

    ensureOutCanvas(w, h) {
      if (!this.outCanvas) {
        const c = document.createElement('canvas');
        c.className = 'cinegrade-rife-surface';
        c.setAttribute('aria-hidden', 'true');
        // Keep tiny mounted WebGPU surface so Chromium keeps backing store live on Optimus GPUs
        c.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1;';
        document.documentElement.appendChild(c);
        this.outCanvas = c;
      }
      if (this.outCanvas.width !== w || this.outCanvas.height !== h) {
        this.outCanvas.width = w;
        this.outCanvas.height = h;
      }
      this.outW = w;
      this.outH = h;
    }

    computeDims() {
      const vw = this.video.videoWidth || 0;
      const vh = this.video.videoHeight || 0;
      if (!vw || !vh) return null;
      let w = vw;
      let h = vh;
      if (Math.max(w, h) > MAX_OUT_EDGE) {
        const scale = MAX_OUT_EDGE / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      // Keep even dims for neural pyramid alignment
      w = Math.max(64, w & ~1);
      h = Math.max(64, h & ~1);
      return { w, h };
    }

    pacerOptions() {
      const modeOpt = this.mode === 2 ? 'auto' : { factor: 2 };
      return {
        ...this.backend.adapters.pacerDefaults(false),
        mode: modeOpt,
        fpsLimit: null,
        limitToDisplay: true,
        fillDisplay: false,
        motionAdaptive: true,
        lookahead: false,
        gpuTimestamps: Boolean(this.backend.info?.timestamps),
        slicePair: true,
        playbackRate: Math.max(0.01, Math.abs(Number(this.video.playbackRate) || 1)),
        midCostSeedMs: 2
      };
    }

    emitStatus() {
      this.onStatus({
        status: this.status,
        error: this.error,
        factor: this.factor,
        fps: this.fps,
        gpuName: this.gpuName,
        modelName: this.modelName,
        width: this.outW,
        height: this.outH
      });
    }

    inUse() {
      const used = this.recent.slice();
      if (this.lastShownSource >= 0) used.push(this.lastShownSource);
      return used;
    }

    acquireOutput(now, dueMs) {
      const slots = this.outputSlots;
      const count = this.stream.report().outputs;
      while (slots.length < count) slots.push({ token: null, freeAt: 0 });
      let slot = slots.findIndex((o) => o.freeAt <= now);
      if (slot < 0) {
        if (count >= MAX_OUTPUTS) return -1;
        slot = this.stream.addOutput();
        slots[slot] = { token: null, freeAt: 0 };
        this.presenter = null; // recreate presenter bindings after pool growth
        this.ensurePresenter();
      }
      slots[slot].token = null;
      slots[slot].freeAt = Math.max(now, dueMs) + OUTPUT_HOLD_MS;
      return slot;
    }

    ensurePresenter() {
      if (!this.presenter && this.backend && this.outCanvas && this.stream) {
        this.presenter = new this.backend.adapters.CanvasPresenter(this.backend.device, this.outCanvas, this.stream);
      }
    }

    generate(now, requests) {
      if (!requests || !requests.length || !this.stream || !this.pacer || !this.costs) return;
      for (const r of requests) {
        const out = this.acquireOutput(now, r.due_ms);
        if (out < 0) {
          this.pacer.skipped(r.id);
          continue;
        }
        const slot = this.outputSlots[out];
        let written = false;
        try {
          written = this.costs.generate(this.stream, r, out);
        } catch {
          written = false;
        }
        if (written) {
          slot.token = r.id >>> 0;
          this.pacer.generated(now, r.id, slot.token);
        } else {
          slot.freeAt = 0;
          this.pacer.skipped(r.id);
        }
      }
    }

    freeStream() {
      this.active = false;
      this.warmedUp = false;
      if (this.ticks) {
        try { this.ticks.stop(); } catch { /* ignore */ }
        this.ticks = null;
      }
      if (this.rvfcId && typeof this.video.cancelVideoFrameCallback === 'function') {
        try { this.video.cancelVideoFrameCallback(this.rvfcId); } catch { /* ignore */ }
        this.rvfcId = 0;
      }
      this.presenter = null;
      this.source = null;
      this.costs = null;
      if (this.pacer) {
        try { this.pacer.free(); } catch { /* ignore */ }
        this.pacer = null;
      }
      if (this.stream) {
        try { this.stream.free(); } catch { /* ignore */ }
        this.stream = null;
      }
      this.prevSlot = -1;
      this.lastShownSource = -1;
      this.lastPts = null;
      this.recent = [];
      this.outputSlots = [];
      this.frameTimes = [];
      this.fps = 0;
      this.factor = 1;
    }

    reset() {
      this.sourceGen++;
      this.prevSlot = -1;
      this.lastShownSource = -1;
      this.lastPts = null;
      this.recent = [];
      this.outputSlots = [];
      if (this.pacer) {
        try { this.pacer.reset(performance.now()); } catch { /* ignore */ }
      }
    }

    async configure(motionMode) {
      const nextMode = Math.max(0, Math.min(2, Math.round(Number(motionMode) || 0)));
      if (nextMode === 0) {
        this.mode = 0;
        this.epoch++;
        this.freeStream();
        this.status = 'idle';
        this.error = '';
        this.emitStatus();
        return;
      }

      this.mode = nextMode;
      if (this.video.paused || this.video.ended || this.video.readyState < 2 || !this.video.videoWidth) {
        // Keep status accurate without spinning GPU while paused
        if (this.active) this.freeStream();
        return;
      }

      // If already running with same dimensions, just update pacer mode cleanly!
      const dims = this.computeDims();
      if (!dims) return;
      if (this.active && this.pacer && this.outW === dims.w && this.outH === dims.h) {
        const opts = this.pacerOptions();
        const key = JSON.stringify(opts);
        if (key !== this.pacerKey) {
          this.pacerKey = key;
          try {
            this.pacer.setOptions(performance.now(), opts);
            this.pacer.reset(performance.now());
          } catch { /* ignore */ }
        }
        return;
      }

      if (this.initInFlight) return;
      this.initInFlight = true;
      const myEpoch = ++this.epoch;
      this.freeStream();
      this.status = 'loading';
      this.error = '';
      this.emitStatus();

      try {
        const backend = await getSharedBackend();
        if (myEpoch !== this.epoch || this.mode === 0 || this.video.paused || this.video.ended) {
          return;
        }
        this.backend = backend;
        this.gpuName = backend.gpuName;
        this.modelName = backend.modelName;

        const dNow = this.computeDims();
        if (!dNow) return;
        this.ensureOutCanvas(dNow.w, dNow.h);

        // Build stream using FlyHighFG2 auto-adaptive internal network (best sharpness + speed on RTX 5050!)
        const useAuto = !backend.integrated && Math.max(dNow.w, dNow.h) > 960;
        const iw = Math.min(848, dNow.w);
        const ih = Math.min(480, dNow.h);
        const sessionOpts = {
          width: dNow.w,
          height: dNow.h,
          internal: useAuto ? 'auto' : [iw, ih],
          k: useAuto ? 0 : 1,
          ...(useAuto ? { preciseMotion: 'auto', crosswind: true, vernier: true } : {}),
          repair: 2, // Anime repeating-pattern repair
          render: 'bicubic',
          staticProtection: true,
          nearestSource: true,
          fastRender: true,
          linearT: true,
          tune: null
        };
        const streamOpts = {
          mode: 'realtime',
          cadence: false,
          sceneCut: { threshold: SCENE_CUT },
          heldFrames: HELD_FRAMES,
          inputs: INPUT_SLOTS,
          outputs: OUTPUT_SLOTS
        };

        this.stream = backend.engine.stream(backend.model, sessionOpts, streamOpts);
        this.source = new backend.adapters.VideoSource(backend.device, this.stream);
        this.ensurePresenter();

        await backend.adapters.warmUp(backend.device, this.stream);
        if (myEpoch !== this.epoch || this.mode === 0 || this.video.paused || this.video.ended) {
          this.freeStream();
          return;
        }

        const pOpts = this.pacerOptions();
        this.pacerKey = JSON.stringify(pOpts);
        this.pacer = new backend.mod.FhPacer(pOpts);
        this.costs = new backend.adapters.CostSampler(this.pacer, backend.nudge, 30);

        this.active = true;
        this.warmedUp = true;
        this.status = 'ready';
        this.error = '';
        this.startLoops(myEpoch);
        this.emitStatus();
      } catch (err) {
        if (myEpoch !== this.epoch) return;
        this.freeStream();
        this.status = 'error';
        this.error = err?.message || 'WebGPU RIFE unavailable';
        this.emitStatus();
      } finally {
        this.initInFlight = false;
      }
    }

    startLoops(myEpoch) {
      const pumpVideoFrame = async (_now, meta) => {
        if (!this.active || myEpoch !== this.epoch || this.video.paused || this.video.ended) return;
        const dims = this.computeDims();
        if (dims && (dims.w !== this.outW || dims.h !== this.outH)) {
          this.configure(this.mode);
          return;
        }

        const stream = this.stream;
        if (!stream || !this.pacer || !this.source) return;

        // Keep raw frame snapshot hook alive for A/B Split Compare
        try { this.onRawFrame(this.video); } catch { /* ignore */ }

        const pts = Number.isFinite(meta?.mediaTime) ? meta.mediaTime * 1000 : performance.now();
        let skipped = 0;
        if (this.lastPts !== null && pts > this.lastPts) {
          const d = pts - this.lastPts;
          if (d > 1 && d < 500) {
            if (d > this.sourceIntervalMs * 1.65) {
              skipped = Math.max(0, Math.round(d / this.sourceIntervalMs) - 1);
            }
            const norm = d / (skipped + 1);
            this.sourceIntervalMs = this.sourceIntervalMs * 0.88 + norm * 0.12;
          }
        }
        this.lastPts = pts;

        const slot = stream.nextInput(this.inUse());
        if (slot < 0) {
          if (stream.report().inputs < MAX_INPUTS) {
            stream.addInput();
            this.presenter = null;
            this.ensurePresenter();
          }
          return;
        }

        try {
          this.source.write(slot, this.video);
        } catch {
          return;
        }

        let kind = 'motion';
        let motion;
        const gen = this.sourceGen;
        if (this.prevSlot >= 0) {
          try {
            const c = await this.backend.nudge.wrap(stream.classify(this.prevSlot, slot));
            if (!this.active || myEpoch !== this.epoch || stream !== this.stream || gen !== this.sourceGen) return;
            kind = c.kind;
            motion = c.motion;
          } catch {
            kind = 'motion';
          }
        }

        const t = performance.now();
        const flush = this.pacer.sourceFrame(t, { id: slot, ptsMs: pts, kind, motion, skipped });
        this.generate(t, flush);
        stream.setPairSlices(this.pacer.pairSlices());
        const p = this.costs.push(stream, slot, pts);
        if (p?.statsPending) {
          try { await this.backend.nudge.wrap(stream.stats()); } catch { /* ignore */ }
        }
        if (!this.active || myEpoch !== this.epoch || stream !== this.stream || gen !== this.sourceGen) return;

        this.prevSlot = slot;
        const playbackRate = Math.max(0.01, Math.abs(Number(this.video.playbackRate) || 1));
        const history = Math.max(3, Math.ceil(this.pacer.delayMs() / Math.max(1, this.sourceIntervalMs / playbackRate)) + 3);
        this.recent.push(slot);
        while (this.recent.length > history) this.recent.shift();
      };

      const scheduleRvfc = () => {
        if (!this.active || myEpoch !== this.epoch) return;
        if (typeof this.video.requestVideoFrameCallback === 'function') {
          this.rvfcId = this.video.requestVideoFrameCallback((now, meta) => {
            pumpVideoFrame(now, meta);
            scheduleRvfc();
          });
        }
      };
      scheduleRvfc();

      this.ticks = new this.backend.adapters.TickSource(this.pacer, (now, tick) => {
        if (!this.active || myEpoch !== this.epoch || !this.stream || !this.presenter) return;

        if (tick.present && tick.present.frame) {
          const f = tick.present.frame;
          let presentFrame = null;
          let isInterpolated = false;

          if ('output' in f) {
            const slot = this.outputSlots.findIndex((o) => o.token === f.output);
            if (slot >= 0) {
              presentFrame = { output: slot };
              this.outputSlots[slot].token = null;
              this.outputSlots[slot].freeAt = 0;
              isInterpolated = true;
            } else if (this.lastShownSource >= 0) {
              presentFrame = { source: this.lastShownSource };
            }
          } else if ('source' in f) {
            presentFrame = { source: f.source };
            this.lastShownSource = f.source;
          }

          if (presentFrame) {
            try {
              this.presenter.present(presentFrame);
              this.presentedCount++;
              this.frameTimes.push(now);
              while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) this.frameTimes.shift();
              this.fps = this.frameTimes.length;
              const liveFactor = (typeof this.pacer.factor === 'function' ? this.pacer.factor() : 0) || tick.factor || this.factor;
              this.factor = liveFactor;
              // Synchronously hand off WebGPU canvas in same turn before compositor clears it!
              this.onPresented(this.outCanvas, this.outW, this.outH, {
                factor: this.factor,
                fps: this.fps,
                interpolated: isInterpolated
              });
            } catch {
              // ignore transient swap errors
            }
          }
        }

        let requests = tick.generate || [];
        if (this.stream.slicesLeft() > 0 && this.stream.slice() === 0) {
          requests = requests.concat(this.pacer.pairReady(now));
        }
        this.generate(now, requests);
      });
      this.ticks.start();
    }

    pause() {
      if (this.active) this.freeStream();
    }

    destroy() {
      this.mode = 0;
      this.epoch++;
      this.freeStream();
      if (this.outCanvas && this.outCanvas.parentElement) {
        this.outCanvas.parentElement.removeChild(this.outCanvas);
      }
      this.outCanvas = null;
    }
  }

  globalThis.CINEGRADE_RIFE = Object.freeze({ RifeEngine });
})();
