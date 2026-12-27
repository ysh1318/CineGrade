/* CineGrade content script: finds primary video, syncs live state, shows HUD toast. */
(() => {
  if (globalThis.__cinegradeContentLoaded) return;
  globalThis.__cinegradeContentLoaded = true;

  const { STORAGE_KEY, DEFAULT_STATE, sanitizeParams } = globalThis.CINEGRADE_CONFIG;
  const { VideoGradeEngine } = globalThis.CINEGRADE_ENGINE;
  const RifeEngine = globalThis.CINEGRADE_RIFE?.RifeEngine || null;
  const AutoDirector = globalThis.CINEGRADE_AUTO?.AutoDirector || null;

  const frameHost = (location.hostname || '').replace(/^www\./, '');
  let topHost = frameHost;
  let state = { ...DEFAULT_STATE };
  let activeVideo = null;
  let engine = null;
  let rife = null;
  let autoDir = null;
  let autoInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
  let autoAiOverride = null;
  let rifeInfo = { status: 'idle', error: '', factor: 1, fps: 0, gpuName: '', modelName: '' };
  let holdRaw = false;
  let lastTelemetry = { mode: 'no-video', reason: 'No video found', fps: 0, renderMs: 0, width: 0, height: 0 };
  let toastHost = null;
  let toastTimer = 0;

  function mergeTelemetry(t) {
    return {
      ...t,
      motionStatus: rifeInfo.status,
      motionError: rifeInfo.error,
      motionFactor: (t && t.motionFactor > 1) ? t.motionFactor : (rifeInfo.factor || 1),
      motionModel: rifeInfo.modelName || '',
      motionGpu: rifeInfo.gpuName || '',
      autoActive: Boolean(autoInfo.active),
      autoLabel: autoInfo.label || '',
      autoSummary: autoInfo.summary || '',
      autoType: autoInfo.showType || '',
      autoCorsBlocked: Boolean(autoInfo.corsBlocked)
    };
  }

  function effectiveRuntimeParams(cfgParams) {
    if (cfgParams.autoAi && autoAiOverride) {
      return { ...cfgParams, ...autoAiOverride };
    }
    return cfgParams;
  }

  const onSeeked = () => {
    if (rife) rife.reset();
    if (engine && engine.mode === 'webgl2') {
      engine.resetTemporal();
      engine.renderFrame(true);
    }
  };

  const onPause = () => {
    if (rife) rife.pause();
    if (autoDir) autoDir.stop();
    if (engine) engine.setExternalDriven(false);
  };

  const onLoadedMeta = () => {
    if (autoDir) autoDir.reset();
    autoAiOverride = null;
    autoInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
    applyCurrent();
  };

  function detachVideoListeners(v) {
    if (!v) return;
    v.removeEventListener('loadedmetadata', onLoadedMeta);
    v.removeEventListener('play', applyCurrent);
    v.removeEventListener('pause', onPause);
    v.removeEventListener('ended', onPause);
    v.removeEventListener('seeked', onSeeked);
  }

  function activeProfileHost() {
    if (topHost && state.profilesByHost && state.profilesByHost[topHost]) return topHost;
    if (frameHost && state.profilesByHost && state.profilesByHost[frameHost]) return frameHost;
    return topHost || frameHost;
  }

  function effectiveConfig() {
    const key = activeProfileHost();
    const profile = key && state.profilesByHost ? state.profilesByHost[key] : null;
    if (profile) {
      return {
        enabled: profile.enabled !== undefined ? Boolean(profile.enabled) : Boolean(state.enabled),
        params: sanitizeParams(profile.params),
        presetId: profile.presetId || state.activePresetId,
        isSiteProfile: true
      };
    }
    return {
      enabled: Boolean(state.enabled),
      params: sanitizeParams(state.params),
      presetId: state.activePresetId,
      isSiteProfile: false
    };
  }

  function findLut(lutId) {
    if (!lutId || !Array.isArray(state.luts)) return null;
    return state.luts.find((l) => l.id === lutId) || null;
  }

  function pickPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    if (videos.length === 0) return null;

    let best = null;
    let bestScore = -1;
    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area < 160 * 90 && videos.length > 1) continue;
      const isVisible = rect.width > 0 && rect.height > 0 && getComputedStyle(v).visibility !== 'hidden';
      if (!isVisible) continue;
      const score = area + (!v.paused ? 2_000_000 : 0) + (v.readyState >= 2 ? 500_000 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function ensureEngine() {
    const target = pickPrimaryVideo();
    if (!target) {
      if (engine) {
        detachVideoListeners(activeVideo);
        if (autoDir) { autoDir.destroy(); autoDir = null; }
        autoAiOverride = null;
        autoInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
        if (rife) { rife.destroy(); rife = null; rifeInfo = { status: 'idle', error: '', factor: 1, fps: 0, gpuName: '', modelName: '' }; }
        engine.destroy();
        engine = null;
        activeVideo = null;
      }
      lastTelemetry = mergeTelemetry({ mode: 'no-video', reason: 'No active video element', fps: 0, renderMs: 0, width: 0, height: 0 });
      return false;
    }

    if (target !== activeVideo) {
      detachVideoListeners(activeVideo);
      if (autoDir) { autoDir.destroy(); autoDir = null; }
      autoAiOverride = null;
      autoInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
      if (rife) { rife.destroy(); rife = null; rifeInfo = { status: 'idle', error: '', factor: 1, fps: 0, gpuName: '', modelName: '' }; }
      if (engine) engine.destroy();
      activeVideo = target;
      engine = new VideoGradeEngine(target, (t) => {
        if (autoDir && engine?.frameIntervalMs > 10) {
          autoDir.setEstimatedFps(1000 / engine.frameIntervalMs);
        }
        lastTelemetry = mergeTelemetry(t);
      });
      if (AutoDirector) {
        autoDir = new AutoDirector(target, (info) => {
          autoInfo = { ...info };
          const cfg = effectiveConfig();
          const activeEnabled = holdRaw ? false : cfg.enabled;
          if (engine) {
            engine.setAutoOffsets(activeEnabled && cfg.params.autoTune ? info.offsets : null);
          }
          if (activeEnabled && cfg.params.autoAi && info.aiRec) {
            const prevKey = autoAiOverride ? JSON.stringify(autoAiOverride) : '';
            const nextKey = JSON.stringify(info.aiRec);
            if (prevKey !== nextKey) {
              autoAiOverride = info.aiRec;
              const runParams = effectiveRuntimeParams(cfg.params);
              const lutEntry = runParams.lutEnabled ? findLut(runParams.lutId) : null;
              const texDataUrl = runParams.textureEnabled && state.textureLayer?.dataUrl ? state.textureLayer.dataUrl : '';
              engine?.apply(true, runParams, state.engineMode || 'auto', lutEntry, texDataUrl);
              syncRife(true, runParams);
            }
          }
          lastTelemetry = mergeTelemetry(lastTelemetry);
        });
      }
      if (RifeEngine) {
        rife = new RifeEngine(target, {
          onRawFrame: (videoEl) => {
            if (engine && engine.params?.compareEnabled) engine.uploadRawSnapshot(videoEl);
            if (autoDir && rife?.sourceIntervalMs > 10) {
              autoDir.setEstimatedFps(1000 / rife.sourceIntervalMs);
            }
          },
          onPresented: (outCanvas, w, h, meta) => {
            if (engine && engine.mode === 'webgl2' && engine.enabled) {
              engine.renderExternalCanvas(outCanvas, w, h, meta);
            }
          },
          onStatus: (info) => {
            rifeInfo = { ...info };
            if (engine) {
              engine.setExternalDriven(info.status === 'ready' && !holdRaw, info);
              lastTelemetry = mergeTelemetry(lastTelemetry);
              engine.emitTelemetry(true);
            }
          }
        });
      }
      target.addEventListener('loadedmetadata', onLoadedMeta, { passive: true });
      target.addEventListener('play', applyCurrent, { passive: true });
      target.addEventListener('pause', onPause, { passive: true });
      target.addEventListener('ended', onPause, { passive: true });
      target.addEventListener('seeked', onSeeked, { passive: true });
    }
    return true;
  }

  function syncAutoDirector(enabled, params) {
    if (!autoDir) return;
    const want = Boolean(enabled && (params.autoTune || params.autoAi));
    if (!params.autoAi) autoAiOverride = null;
    if (!want || activeVideo?.paused || activeVideo?.ended) {
      autoDir.stop();
      if (!params.autoTune) {
        engine?.setAutoOffsets(null);
      }
      if (!want) {
        autoInfo = { active: false, showType: '', label: '', summary: '', offsets: null, aiRec: null, corsBlocked: false };
      }
      return;
    }
    autoDir.start();
    engine?.setAutoOffsets(params.autoTune ? autoInfo.offsets : null);
  }

  function syncRife(enabled, params) {
    if (!rife) return;
    const desired = enabled && !holdRaw && !activeVideo?.paused && !activeVideo?.ended
      ? Math.round(params.motionMode || 0)
      : 0;
    if (desired === 0) {
      if (engine) engine.setExternalDriven(false);
      rife.configure(0);
    } else {
      rife.configure(desired);
    }
  }

  function applyCurrent() {
    if (!ensureEngine()) return;
    const cfg = effectiveConfig();
    const activeEnabled = holdRaw ? false : cfg.enabled;
    syncAutoDirector(activeEnabled, cfg.params);
    const runParams = effectiveRuntimeParams(cfg.params);
    const lutEntry = runParams.lutEnabled ? findLut(runParams.lutId) : null;
    const texDataUrl = runParams.textureEnabled && state.textureLayer?.dataUrl ? state.textureLayer.dataUrl : '';
    engine.apply(activeEnabled, runParams, state.engineMode || 'auto', lutEntry, texDataUrl);
    syncRife(activeEnabled, runParams);
    if (engine.mode !== 'webgl2') {
      engine.emitTelemetry(true);
    }
  }

  function showToast(text) {
    if (window.top !== window) return; // Toast only in top frame
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.style.cssText = 'position:fixed;top:18px;right:18px;z-index:2147483647;pointer-events:none;';
      const shadow = toastHost.attachShadow({ mode: 'closed' });
      const style = document.createElement('style');
      style.textContent = `
        .pill {
          font: 600 12px/1.2 ui-sans-serif, system-ui, -apple-system, sans-serif;
          color: #f8fafc;
          background: rgba(14, 16, 20, 0.88);
          border: 1px solid rgba(245, 158, 11, 0.65);
          padding: 8px 13px;
          border-radius: 999px;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
          backdrop-filter: blur(8px);
          transition: opacity 0.2s ease, transform 0.2s ease;
          opacity: 0;
          transform: translateY(-6px);
          display: flex;
          align-items: center;
          gap: 7px;
        }
        .pill.show { opacity: 1; transform: translateY(0); }
        .dot { width: 7px; height: 7px; border-radius: 50%; background: #f59e0b; }
      `;
      const pill = document.createElement('div');
      pill.className = 'pill';
      pill.innerHTML = '<span class="dot" aria-hidden="true"></span><span class="label"></span>';
      shadow.append(style, pill);
      toastHost._pill = pill;
      toastHost._label = pill.querySelector('.label');
      document.documentElement.appendChild(toastHost);
    }

    toastHost._label.textContent = text;
    requestAnimationFrame(() => toastHost._pill.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastHost?._pill?.classList.remove('show');
    }, 1500);
  }

  async function loadStateAndApply() {
    try {
      const hostReply = await chrome.runtime.sendMessage({ type: 'CINEGRADE_GET_TAB_HOST' });
      if (hostReply?.host) topHost = hostReply.host;
    } catch {
      // Fallback to frameHost or ancestorOrigins
      try {
        const ao = location.ancestorOrigins;
        if (ao && ao.length > 0) {
          topHost = new URL(ao[ao.length - 1]).hostname.replace(/^www\./, '');
        }
      } catch {
        // ignore
      }
    }
    try {
      const data = await chrome.storage.local.get(STORAGE_KEY);
      if (data && data[STORAGE_KEY]) {
        state = { ...DEFAULT_STATE, ...data[STORAGE_KEY] };
      }
    } catch {
      // extension reloaded or unavailable
    }
    applyCurrent();
  }

  // Expose frame probe for reliable multi-frame inspection via chrome.scripting.executeScript
  globalThis.__cinegradeGetStatus = () => {
    ensureEngine();
    let area = 0;
    if (activeVideo) {
      const r = activeVideo.getBoundingClientRect();
      area = Math.round(r.width * r.height);
    }
    return {
      injected: true,
      hasVideo: Boolean(activeVideo),
      isTop: window.top === window,
      host: topHost || frameHost,
      frameHost,
      area,
      telemetry: lastTelemetry
    };
  };

  // Watch for dynamic video insertion without thrashing layout during chat/subtitle mutations
  function mutationTouchesVideo(mutations) {
    if (!activeVideo || !activeVideo.isConnected) return true;
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'VIDEO' || (n.childElementCount > 0 && n.querySelector?.('video'))) return true;
      }
      for (const n of m.removedNodes) {
        if (n === activeVideo || (n.nodeType === 1 && n.contains?.(activeVideo))) return true;
      }
    }
    return false;
  }

  let scanTimer = 0;
  let pendingScan = false;
  const observer = new MutationObserver((mutations) => {
    if (!mutationTouchesVideo(mutations)) return;
    pendingScan = true;
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      if (!pendingScan) return;
      pendingScan = false;
      const candidate = pickPrimaryVideo();
      if (candidate !== activeVideo) {
        applyCurrent();
      }
    }, 220);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener('fullscreenchange', () => {
    setTimeout(() => {
      if (engine) engine.mountCanvas();
      applyCurrent();
    }, 60);
  }, { passive: true });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
    state = { ...DEFAULT_STATE, ...changes[STORAGE_KEY].newValue };
    applyCurrent();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;

    if (msg.type === 'CINEGRADE_PING') {
      ensureEngine();
      sendResponse({
        ok: true,
        hasVideo: Boolean(activeVideo),
        host: topHost || frameHost,
        frameHost,
        isTop: window.top === window,
        telemetry: lastTelemetry
      });
      return false;
    }

    if (msg.type === 'CINEGRADE_LIVE_PREVIEW') {
      // Zero-latency slider preview without waiting for storage write round-trip
      const cfg = effectiveConfig();
      const previewParams = sanitizeParams(msg.params);
      const previewEnabled = msg.enabled !== undefined ? Boolean(msg.enabled) : cfg.enabled;
      const lutEntry = previewParams.lutEnabled ? findLut(previewParams.lutId) : null;
      const texDataUrl = previewParams.textureEnabled && state.textureLayer?.dataUrl ? state.textureLayer.dataUrl : '';
      if (ensureEngine()) {
        syncAutoDirector(previewEnabled, previewParams);
        const runParams = effectiveRuntimeParams(previewParams);
        engine.apply(previewEnabled, runParams, msg.engineMode || state.engineMode || 'auto', lutEntry, texDataUrl);
        syncRife(previewEnabled, runParams);
        sendResponse({ ok: true, telemetry: mergeTelemetry(lastTelemetry) });
      } else {
        sendResponse({ ok: true, telemetry: mergeTelemetry(lastTelemetry) });
      }
      return false;
    }

    if (msg.type === 'CINEGRADE_HOLD_RAW') {
      holdRaw = Boolean(msg.hold);
      applyCurrent();
      sendResponse({ ok: true, holdRaw });
      return false;
    }

    if (msg.type === 'CINEGRADE_TOAST') {
      showToast(String(msg.text || 'CineGrade updated'));
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  window.addEventListener('pagehide', () => {
    if (autoDir) { autoDir.destroy(); autoDir = null; }
    if (rife) { rife.destroy(); rife = null; }
  });

  loadStateAndApply();
})();
