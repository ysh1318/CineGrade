/* CineGrade Studio UI v2.2.0 — ArtCNN C4F32 + Anime4K v4.1 + FlyHighFG2 + Auto Director + Film LUTs. */
(() => {
  const {
    STORAGE_KEY,
    DEFAULT_PARAMS,
    DEFAULT_STATE,
    BUILTIN_PRESETS,
    SLIDER_SECTIONS,
    formatParam,
    sanitizeParams
  } = globalThis.CINEGRADE_CONFIG;
  const { parseCube } = globalThis.CINEGRADE_LUT;

  const isSidePanel = document.body.classList.contains('mode-sidepanel');

  // Plain-English short labels for preset cards (no shader jargon clutter!)
  const SHORT_LABELS = Object.freeze({
    neutral: 'Untouched original',
    anime_crisp: 'Clean natural favorite',
    monster_35mm: '2000s cel film look',
    ufotable_hd: 'Sharp balanced polish',
    anime_vibrant: 'Warm sunlit skies',
    cinema_teal: 'Subtle movie contrast',
    kodak_2383: 'Warm analog print',
    neo_noir: 'Moody dark contrast',
    night_oled: 'Easy on eyes at night'
  });

  const BUILTIN_LUTS = Object.freeze([
    { id: 'builtin_kodak_2383', name: 'Kodak 2383', file: 'kodak_2383.cube', hint: 'Cinema print' },
    { id: 'builtin_kodak_2393', name: 'Kodak 2393', file: 'kodak_2393.cube', hint: 'Deep theater' },
    { id: 'builtin_fuji_3513', name: 'Fuji 3513', file: 'fuji_3513.cube', hint: 'Cool anime' },
    { id: 'builtin_fuji_3510', name: 'Fuji 3510', file: 'fuji_3510.cube', hint: 'Warm print' },
    { id: 'builtin_portra_400', name: 'Portra 400', file: 'kodak_portra_400.cube', hint: 'Natural skin' },
    { id: 'builtin_velvia_50', name: 'Velvia 50', file: 'fuji_velvia_50.cube', hint: 'Vivid skies' },
    { id: 'builtin_classic_chrome', name: 'Classic Chrome', file: 'fuji_classic_chrome.cube', hint: 'Moody noir' },
    { id: 'builtin_ektar_100', name: 'Ektar 100', file: 'kodak_ektar_100.cube', hint: 'Crisp daylight' }
  ]);

  // Compact friendly labels for sliders inside Tune accordions
  const TUNE_GROUPS = Object.freeze([
    {
      id: 'ai',
      title: 'AI & Lines',
      openDefault: true,
      sections: [
        {
          title: '',
          keys: ['cnnStrength', 'lineThin', 'lineDarken', 'clarity', 'godRays', 'godRayPos']
        }
      ]
    },
    {
      id: 'color',
      title: 'Light & Color',
      openDefault: false,
      sections: [
        { title: 'Light', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'gamma'] },
        { title: 'Color', keys: ['temperature', 'tint', 'saturation', 'vibrance'] },
        { title: 'Split Tone', keys: ['shadowHue', 'shadowSat', 'highlightHue', 'highlightSat', 'splitBalance'] }
      ]
    },
    {
      id: 'film',
      title: 'Film & Texture',
      openDefault: false,
      sections: [
        { title: 'Cleanup & Polish', keys: ['sharpen', 'denoise', 'deband', 'antiShimmer', 'atmosphere', 'paperTexture', 'chromaFringe'] },
        { title: 'Cinema Optics', keys: ['bloom', 'halation', 'vignette', 'filmGrain', 'letterbox'] }
      ],
      hasTextureUpload: true
    }
  ]);

  // Index slider definitions by key from config.js (single source of truth!)
  const SLIDER_META = new Map();
  for (const list of Object.values(SLIDER_SECTIONS)) {
    for (const sec of list) {
      for (const c of sec.controls) SLIDER_META.set(c.key, c);
    }
  }

  let state = structuredClone(DEFAULT_STATE);
  let activeTab = null;
  let activeHost = '';
  let activeVideoFrameId = null;
  let lastLocalWriteAt = 0;
  let autoInjectAttemptedTabId = null;
  let siteTelemetry = { mode: 'no-video', reason: 'Checking tab…', fps: 0, renderMs: 0, width: 0, height: 0 };
  let saveTimer = 0;
  let pingTimer = 0;
  const sliderRefs = new Map();
  const groupCountEls = new Map();

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'dataset' && v && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else if (v !== null && v !== undefined && v !== false) {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function hasSiteProfile() {
    return Boolean(activeHost && state.profilesByHost && state.profilesByHost[activeHost]);
  }

  function getActiveConfig() {
    if (hasSiteProfile()) {
      const p = state.profilesByHost[activeHost];
      return {
        enabled: Boolean(p.enabled),
        presetId: p.presetId || state.activePresetId,
        params: sanitizeParams(p.params),
        isSite: true
      };
    }
    return {
      enabled: Boolean(state.enabled),
      presetId: state.activePresetId,
      params: sanitizeParams(state.params),
      isSite: false
    };
  }

  function setActiveConfigPatch(patch) {
    if (hasSiteProfile()) {
      const cur = state.profilesByHost[activeHost];
      state.profilesByHost[activeHost] = {
        enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
        presetId: patch.presetId !== undefined ? patch.presetId : cur.presetId,
        params: patch.params ? sanitizeParams(patch.params) : sanitizeParams(cur.params)
      };
    } else {
      if (patch.enabled !== undefined) state.enabled = Boolean(patch.enabled);
      if (patch.presetId !== undefined) state.activePresetId = patch.presetId;
      if (patch.params) state.params = sanitizeParams(patch.params);
    }
  }

  function syncSliderVisual(input) {
    input.style.setProperty('--attr-min', input.min || '0');
    input.style.setProperty('--attr-max', input.max || '100');
    input.style.setProperty('--control-value', input.value);
  }

  async function saveStateNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    lastLocalWriteAt = Date.now();
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      lastLocalWriteAt = Date.now();
      chrome.storage.local.set({ [STORAGE_KEY]: state }).catch((err) => {
        showFeedback(`Storage error: ${err.message}`, true);
      });
    }, 110);
  }

  async function sendLivePreview() {
    if (!activeTab?.id) return;
    const cfg = getActiveConfig();
    try {
      const msg = {
        type: 'CINEGRADE_LIVE_PREVIEW',
        enabled: cfg.enabled,
        params: cfg.params,
        engineMode: state.engineMode
      };
      const opts = typeof activeVideoFrameId === 'number' ? { frameId: activeVideoFrameId } : undefined;
      const res = opts
        ? await chrome.tabs.sendMessage(activeTab.id, msg, opts)
        : await chrome.tabs.sendMessage(activeTab.id, msg);
      if (res?.telemetry) {
        siteTelemetry = res.telemetry;
        renderTelemetry();
      }
    } catch {
      // Restricted page or frame navigated
    }
  }

  async function sendHoldRaw(hold) {
    if (!activeTab?.id) return;
    try {
      const opts = typeof activeVideoFrameId === 'number' ? { frameId: activeVideoFrameId } : undefined;
      if (opts) await chrome.tabs.sendMessage(activeTab.id, { type: 'CINEGRADE_HOLD_RAW', hold }, opts);
      else await chrome.tabs.sendMessage(activeTab.id, { type: 'CINEGRADE_HOLD_RAW', hold });
    } catch {
      // ignore
    }
  }

  async function autoInjectAllFrames(tabId) {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: [
        'shared/config.js',
        'content/lut-parser.js',
        'content/anime4k-cnn.js',
        'content/artcnn-c4f32.js',
        'content/auto-director.js',
        'content/rife-engine.js',
        'content/shader-engine.js',
        'content/content.js'
      ]
    });
  }

  async function probeAllFrames(tabId) {
    return await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => (typeof globalThis.__cinegradeGetStatus === 'function' ? globalThis.__cinegradeGetStatus() : null)
    });
  }

  async function pingActiveTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      activeTab = tab || null;
      if (tab?.url) {
        try {
          activeHost = new URL(tab.url).hostname.replace(/^www\./, '');
        } catch {
          activeHost = '';
        }
      } else {
        activeHost = '';
      }
      if (!tab?.id) {
        activeVideoFrameId = null;
        siteTelemetry = { mode: 'no-video', reason: 'No active tab', fps: 0, renderMs: 0, width: 0, height: 0 };
        renderTelemetry();
        return;
      }

      const url = tab.url || '';
      if (url.startsWith('chrome://') || url.startsWith('edge://') || url.startsWith('chrome-extension://')) {
        activeVideoFrameId = null;
        siteTelemetry = { mode: 'no-video', reason: 'Browser system page', fps: 0, renderMs: 0, width: 0, height: 0 };
        renderTelemetry();
        return;
      }
      if (url.startsWith('file://')) {
        activeVideoFrameId = null;
        siteTelemetry = { mode: 'no-video', reason: 'Enable "Allow access to file URLs" in chrome://extensions', fps: 0, renderMs: 0, width: 0, height: 0 };
        renderTelemetry();
        return;
      }

      let results = await probeAllFrames(tab.id);
      const anyHasVideo = results.some((r) => r?.result?.hasVideo);
      if (!anyHasVideo && autoInjectAttemptedTabId !== tab.id) {
        autoInjectAttemptedTabId = tab.id;
        await autoInjectAllFrames(tab.id);
        await new Promise((r) => setTimeout(r, 180));
        results = await probeAllFrames(tab.id);
      }

      let best = null;
      for (const r of results) {
        const res = r?.result;
        if (!res || !res.hasVideo) continue;
        if (!best || (res.area || 0) > (best.result.area || 0)) best = r;
      }

      if (best) {
        activeVideoFrameId = best.frameId;
        siteTelemetry = { ...best.result.telemetry };
        if (!best.result.isTop && best.result.frameHost && siteTelemetry.mode === 'css') {
          siteTelemetry.reason = `${siteTelemetry.reason} (${best.result.frameHost})`;
        }
      } else {
        activeVideoFrameId = null;
        const injectedCount = results.filter((r) => r?.result?.injected).length;
        siteTelemetry = {
          mode: 'no-video',
          reason: injectedCount === 0 ? 'Reload page to attach CineGrade' : 'No video playing — press Play',
          fps: 0,
          renderMs: 0,
          width: 0,
          height: 0
        };
      }
    } catch (err) {
      activeVideoFrameId = null;
      siteTelemetry = {
        mode: 'no-video',
        reason: err?.message?.includes('Cannot access') ? 'Restricted page' : 'Reload page to attach CineGrade',
        fps: 0,
        renderMs: 0,
        width: 0,
        height: 0
      };
    }
    renderTelemetry();
  }

  // DOM References
  const root = document.getElementById('studio-root');
  let masterBtn, hostLabel, statusBadge, metricsEl, noticeBar;
  let compareBtn, wipeDrawer, compareSlider, compareVal;
  let qualityBtns = [];
  let upscalerBtns = [];
  let upscalerRow;
  let motionBtns = [];
  let upscalePill, clampPill, autoTunePill, autoAiPill, autoReadoutEl;
  let presetGrid, siteProfileBtn;
  let lutListEl, lutStrengthSlider, lutStrengthVal, lutToggleBtn;
  let texToggleBtn, texOpacitySlider, texOpacityVal, texScaleSlider, texScaleVal, texBlendSelect, texMetaEl, texFeedbackEl;
  let engineSelect, feedbackEl;

  function showFeedback(msg, isError = false) {
    if (!feedbackEl) return;
    feedbackEl.textContent = msg;
    feedbackEl.classList.toggle('error', Boolean(isError));
  }

  function makeSwitch(label, onClick) {
    const btn = el('button', {
      type: 'button',
      className: 'switch-btn',
      role: 'switch',
      'aria-checked': 'false',
      'aria-label': label
    }, [
      el('span', { className: 'switch-track', 'aria-hidden': 'true' }, [el('span', { className: 'switch-thumb' })]),
      el('span', { className: 'switch-text', text: 'OFF' })
    ]);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function setSwitchState(btn, checked) {
    if (!btn) return;
    btn.setAttribute('aria-checked', checked ? 'true' : 'false');
    const txt = btn.querySelector('.switch-text');
    if (txt) txt.textContent = checked ? 'ON' : 'OFF';
  }

  function buildShell() {
    root.textContent = '';

    hostLabel = el('p', { className: 'brand-sub', text: 'Detecting tab…' });
    masterBtn = makeSwitch('Toggle CineGrade on or off', async () => {
      const cfg = getActiveConfig();
      setActiveConfigPatch({ enabled: !cfg.enabled });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    const headerActions = [masterBtn];
    if (!isSidePanel) {
      const dockBtn = el('button', {
        type: 'button',
        className: 'btn',
        title: 'Dock Side Panel beside your video',
        text: 'Dock'
      });
      dockBtn.addEventListener('click', async () => {
        try {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab) {
            await chrome.sidePanel.open({ windowId: tab.windowId });
            window.close();
          }
        } catch (err) {
          showFeedback(`Side panel failed: ${err.message}`, true);
        }
      });
      headerActions.push(dockBtn);
    }

    const header = el('header', { className: 'studio-header' }, [
      el('div', { className: 'brand' }, [
        el('div', { className: 'brand-mark', 'aria-hidden': 'true', text: 'CG' }),
        el('div', { className: 'brand-text' }, [
          el('h1', { text: 'CineGrade' }),
          hostLabel
        ])
      ]),
      el('div', { className: 'header-actions' }, headerActions)
    ]);

    statusBadge = el('span', { className: 'status-badge', dataset: { state: 'no-video' }, text: '○ Waiting' });
    metricsEl = el('span', { className: 'metrics', text: '—' });
    const telemetryBar = el('div', { className: 'telemetry-bar' }, [statusBadge, metricsEl]);
    noticeBar = el('div', { className: 'notice-bar', hidden: true });

    // Always-accessible Compare Bar
    const holdRawBtn = el('button', {
      type: 'button',
      className: 'btn btn-hold',
      title: 'Hold to flash untouched original frame',
      text: 'Hold RAW'
    });
    holdRawBtn.addEventListener('pointerdown', () => { holdRawBtn.dataset.holding = 'true'; sendHoldRaw(true); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      holdRawBtn.addEventListener(ev, () => {
        if (holdRawBtn.dataset.holding === 'true') {
          holdRawBtn.dataset.holding = 'false';
          sendHoldRaw(false);
        }
      });
    }

    compareBtn = makeSwitch('Toggle Split Screen A/B Compare', async () => {
      const cfg = getActiveConfig();
      cfg.params.compareEnabled = !cfg.params.compareEnabled;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    siteProfileBtn = el('button', {
      type: 'button',
      className: 'btn',
      title: 'Save a separate look for this website',
      text: 'Pin Site'
    });
    siteProfileBtn.addEventListener('click', async () => {
      if (!activeHost) return;
      if (hasSiteProfile()) {
        const cur = state.profilesByHost[activeHost];
        state.enabled = Boolean(cur.enabled);
        state.activePresetId = cur.presetId || state.activePresetId;
        state.params = sanitizeParams(cur.params);
        delete state.profilesByHost[activeHost];
      } else {
        state.profilesByHost[activeHost] = {
          enabled: Boolean(state.enabled),
          presetId: state.activePresetId,
          params: sanitizeParams(state.params)
        };
      }
      syncAllUI();
      await saveStateNow();
    });

    compareVal = el('span', { className: 'slider-value', text: '50%' });
    compareSlider = el('input', {
      type: 'range', id: 'compare-split', className: 'grade-slider',
      min: '0', max: '100', step: '1', value: '50',
      'aria-label': 'Split compare position'
    });
    compareSlider.addEventListener('input', () => {
      syncSliderVisual(compareSlider);
      const val = Number(compareSlider.value);
      compareVal.textContent = `${val}%`;
      const cfg = getActiveConfig();
      cfg.params.compareSplit = val;
      cfg.params.compareEnabled = true;
      setActiveConfigPatch({ params: cfg.params });
      setSwitchState(compareBtn, true);
      sendLivePreview();
      scheduleSave();
    });

    wipeDrawer = el('div', { className: 'wipe-drawer', hidden: true }, [
      el('span', { className: 'wipe-label', text: 'Split' }),
      compareSlider,
      compareVal
    ]);

    const quickStrip = el('div', { className: 'quick-strip' }, [
      el('div', { className: 'quick-strip-row' }, [
        holdRawBtn,
        el('span', { className: 'wipe-label', text: 'Split' }),
        compareBtn,
        el('span', { className: 'spacer' }),
        siteProfileBtn
      ]),
      wipeDrawer
    ]);

    // 3 Uncluttered Tabs
    const tabDefs = [
      { id: 'watch', label: 'Watch' },
      { id: 'tune', label: 'Tune' },
      { id: 'files', label: 'LUT & Gear' }
    ];
    const tabButtons = [];
    const tabPanels = [];
    const tablist = el('div', { className: 'tablist', role: 'tablist', 'aria-label': 'CineGrade sections' });

    function selectTab(targetId, moveFocus = false) {
      for (const b of tabButtons) {
        const active = b.dataset.tab === targetId;
        b.setAttribute('aria-selected', active ? 'true' : 'false');
        b.setAttribute('tabindex', active ? '0' : '-1');
        if (active && moveFocus) b.focus();
      }
      for (const p of tabPanels) {
        const active = p.dataset.tab === targetId;
        if (active) { p.removeAttribute('hidden'); p.setAttribute('tabindex', '0'); }
        else { p.setAttribute('hidden', 'until-found'); p.removeAttribute('tabindex'); }
      }
    }

    tabDefs.forEach((t, idx) => {
      const btn = el('button', {
        type: 'button', role: 'tab', id: `tab-${t.id}`, className: 'tab-btn',
        'aria-selected': idx === 0 ? 'true' : 'false',
        tabindex: idx === 0 ? '0' : '-1',
        dataset: { tab: t.id },
        text: t.label
      });
      btn.addEventListener('click', () => selectTab(t.id));
      btn.addEventListener('keydown', (e) => {
        let next = -1;
        if (e.key === 'ArrowRight') next = (idx + 1) % tabDefs.length;
        else if (e.key === 'ArrowLeft') next = (idx - 1 + tabDefs.length) % tabDefs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabDefs.length - 1;
        if (next >= 0) { e.preventDefault(); selectTab(tabDefs[next].id, true); }
      });
      tabButtons.push(btn);
      tablist.appendChild(btn);

      const panel = el('div', {
        role: 'tabpanel',
        'aria-labelledby': `tab-${t.id}`,
        dataset: { tab: t.id },
        hidden: idx === 0 ? false : 'until-found',
        tabindex: idx === 0 ? '0' : null
      });
      panel.addEventListener('beforematch', () => selectTab(t.id));
      tabPanels.push(panel);
    });

    const topChrome = el('div', { className: 'top-chrome' }, [header, telemetryBar, noticeBar, quickStrip, tablist]);

    tabPanels[0].appendChild(buildWatchPanel());
    tabPanels[1].appendChild(buildTunePanel());
    tabPanels[2].appendChild(buildFilesPanel());

    const footer = el('footer', { className: 'footer-shortcuts' }, [
      el('span', {}, [el('span', { className: 'kbd', text: 'Alt+Shift+G' }), ' On/Off']),
      el('span', {}, [el('span', { className: 'kbd', text: 'Alt+Shift+C' }), ' Split']),
      el('span', {}, [el('span', { className: 'kbd', text: 'Alt+Shift+S' }), ' Dock'])
    ]);

    root.appendChild(el('div', { className: 'studio-shell' }, [topChrome, ...tabPanels, footer]));
  }

  function buildWatchPanel() {
    // 1. Plain-English AI Quality Card
    const modes = [
      { value: 0, main: 'Off', sub: 'None' },
      { value: 1, main: 'Fast', sub: 'Light' },
      { value: 2, main: 'Daily', sub: 'Balanced' },
      { value: 3, main: 'Best', sub: 'CNN-VL' },
      { value: 4, main: 'GAN', sub: 'Max AI' }
    ];
    qualityBtns = modes.map((m) => {
      const b = el('button', {
        type: 'button', className: 'seg-btn',
        'aria-pressed': 'false', dataset: { mode: String(m.value) }
      }, [
        el('span', { className: 'seg-main', text: m.main }),
        el('span', { className: 'seg-sub', text: m.sub })
      ]);
      b.addEventListener('click', async () => {
        const cfg = getActiveConfig();
        cfg.params.cnnMode = m.value;
        if (m.value > 0 && cfg.params.cnnStrength <= 0.05) cfg.params.cnnStrength = 0.8;
        setActiveConfigPatch({ params: cfg.params, enabled: true });
        syncAllUI();
        await sendLivePreview();
        await saveStateNow();
      });
      return b;
    });

    upscalePill = el('button', {
      type: 'button', className: 'pill-toggle', 'aria-pressed': 'false',
      title: 'Doubles sharpness on 720p–1440p streams (e.g. 1440×1080 → 2880×2160)'
    }, [
      el('span', { text: '2× Upscale' }),
      el('span', { className: 'pill-state', text: 'OFF' })
    ]);
    upscalePill.addEventListener('click', async () => {
      const cfg = getActiveConfig();
      cfg.params.upscaleX2 = !cfg.params.upscaleX2;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    clampPill = el('button', {
      type: 'button', className: 'pill-toggle', 'aria-pressed': 'true',
      title: 'Stops bright white edges (bandages, shirts) from glowing or haloing'
    }, [
      el('span', { text: 'No Halos' }),
      el('span', { className: 'pill-state', text: 'ON' })
    ]);
    clampPill.addEventListener('click', async () => {
      const cfg = getActiveConfig();
      cfg.params.clampHighlights = !cfg.params.clampHighlights;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    const motionModes = [
      { value: 0, main: 'Off', sub: 'Native' },
      { value: 1, main: 'Neural 2×', sub: '48 fps' },
      { value: 2, main: 'Auto Hz', sub: 'Max 165' }
    ];
    motionBtns = motionModes.map((m) => {
      const b = el('button', {
        type: 'button', className: 'seg-btn',
        'aria-pressed': 'false', dataset: { motion: String(m.value) }
      }, [
        el('span', { className: 'seg-main', text: m.main }),
        el('span', { className: 'seg-sub', text: m.sub })
      ]);
      b.addEventListener('click', async () => {
        const cfg = getActiveConfig();
        cfg.params.motionMode = m.value;
        cfg.params.smoothMotion = false;
        setActiveConfigPatch({ params: cfg.params, enabled: true });
        syncAllUI();
        await sendLivePreview();
        await saveStateNow();
      });
      return b;
    });

    const upscalerModes = [
      { value: 0, main: 'Anime4K', sub: 'Fast x2' },
      { value: 1, main: 'ArtCNN', sub: 'C4F16' },
      { value: 2, main: 'ArtCNN DN', sub: 'Denoise' }
    ];
    upscalerBtns = upscalerModes.map((m) => {
      const b = el('button', {
        type: 'button', className: 'seg-btn',
        'aria-pressed': 'false', dataset: { upscaler: String(m.value) }
      }, [
        el('span', { className: 'seg-main', text: m.main }),
        el('span', { className: 'seg-sub', text: m.sub })
      ]);
      b.addEventListener('click', async () => {
        const cfg = getActiveConfig();
        cfg.params.upscalerMode = m.value;
        cfg.params.upscaleX2 = true;
        setActiveConfigPatch({ params: cfg.params, enabled: true });
        syncAllUI();
        await sendLivePreview();
        await saveStateNow();
      });
      return b;
    });
    upscalerRow = el('div', { className: 'segmented segmented-3', role: 'group', 'aria-label': '2x upscaler model', hidden: true }, upscalerBtns);

    const qualityCard = el('div', { className: 'card' }, [
      el('div', { className: 'card-head' }, [
        el('h2', { className: 'section-heading', text: 'AI Clarity' }),
        el('span', { className: 'hint', text: 'Anime4K · ArtCNN' })
      ]),
      el('div', { className: 'segmented', role: 'group', 'aria-label': 'AI clarity level' }, qualityBtns),
      el('div', { className: 'pill-row' }, [upscalePill, clampPill]),
      upscalerRow,
      el('div', { className: 'card-head subcard-divider' }, [
        el('h2', { className: 'section-heading', text: 'AI Motion' }),
        el('span', { className: 'hint', text: 'FlyHighFG2 · WebGPU' })
      ]),
      el('div', { className: 'segmented segmented-3', role: 'group', 'aria-label': 'Neural frame generation mode' }, motionBtns)
    ]);

    autoTunePill = el('button', {
      type: 'button', className: 'pill-toggle', 'aria-pressed': 'false',
      title: 'Adapts your active Look to each show’s contrast, color, softness & live scene lighting (never modifies your saved preset)'
    }, [
      el('span', { text: 'Auto Tune' }),
      el('span', { className: 'pill-state', text: 'OFF' })
    ]);
    autoTunePill.addEventListener('click', async () => {
      const cfg = getActiveConfig();
      cfg.params.autoTune = !cfg.params.autoTune;
      setActiveConfigPatch({ params: cfg.params, enabled: true });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    autoAiPill = el('button', {
      type: 'button', className: 'pill-toggle', 'aria-pressed': 'false',
      title: 'Automatically picks AI Clarity, 2× Upscale & AI Motion based on whether it’s Soft/Classic/Modern Anime or Live Action'
    }, [
      el('span', { text: 'Auto AI' }),
      el('span', { className: 'pill-state', text: 'OFF' })
    ]);
    autoAiPill.addEventListener('click', async () => {
      const cfg = getActiveConfig();
      cfg.params.autoAi = !cfg.params.autoAi;
      setActiveConfigPatch({ params: cfg.params, enabled: true });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    autoReadoutEl = el('div', { className: 'auto-readout', hidden: true, text: 'Analyzing show…' });

    const autoCard = el('div', { className: 'card' }, [
      el('div', { className: 'card-head' }, [
        el('h2', { className: 'section-heading', text: 'Auto Director' }),
        el('span', { className: 'hint', text: 'Local CV' })
      ]),
      el('div', { className: 'pill-row' }, [autoTunePill, autoAiPill]),
      autoReadoutEl
    ]);

    // 2. Clean 1-Click Looks Grid
    presetGrid = el('div', { className: 'preset-grid' });

    const looksWrap = el('div', { className: 'card' }, [
      el('h2', { className: 'section-heading', text: 'Looks' }),
      presetGrid
    ]);

    // 3. Save Custom Look (1 compact row)
    const nameInput = el('input', {
      type: 'text', className: 'text-input',
      placeholder: 'Save current look as…',
      maxLength: '32', 'aria-label': 'Custom look name'
    });
    const saveBtn = el('button', { type: 'button', className: 'btn btn-primary', text: 'Save' });
    saveBtn.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) { nameInput.focus(); return; }
      const cfg = getActiveConfig();
      const newPreset = {
        id: `custom_${Date.now()}`,
        name,
        swatches: ['#f59e0b', '#06b6d4', '#1e293b'],
        description: 'Custom saved look',
        params: sanitizeParams({ ...cfg.params, compareEnabled: false })
      };
      state.customPresets = [...(state.customPresets || []), newPreset];
      setActiveConfigPatch({ presetId: newPreset.id });
      nameInput.value = '';
      syncAllUI();
      await saveStateNow();
    });

    const saveRow = el('div', { className: 'inline-form' }, [nameInput, saveBtn]);
    return el('div', { className: 'panel-inner' }, [qualityCard, autoCard, looksWrap, saveRow]);
  }

  function renderPresetGrid() {
    if (!presetGrid) return;
    presetGrid.textContent = '';
    const cfg = getActiveConfig();
    const all = [...BUILTIN_PRESETS, ...(state.customPresets || [])];

    for (const preset of all) {
      const isCustom = preset.id.startsWith('custom_');
      const card = el('button', {
        type: 'button',
        className: 'preset-card',
        'aria-pressed': cfg.presetId === preset.id ? 'true' : 'false'
      }, [
        el('div', { className: 'preset-swatches', 'aria-hidden': 'true' },
          (preset.swatches || ['#334155', '#64748b', '#94a3b8']).map((hex) => {
            const d = el('span', { className: 'preset-swatch' });
            d.style.backgroundColor = hex;
            return d;
          })
        ),
        el('span', { className: 'preset-name', text: preset.name }),
        el('p', { className: 'preset-short', text: SHORT_LABELS[preset.id] || preset.description || 'Custom look' })
      ]);

      card.addEventListener('click', async () => {
        const cur = getActiveConfig();
        const nextParams = sanitizeParams({
          ...preset.params,
          compareEnabled: cur.params.compareEnabled,
          compareSplit: cur.params.compareSplit,
          upscaleX2: cur.params.upscaleX2,
          upscalerMode: cur.params.upscalerMode,
          clampHighlights: cur.params.clampHighlights,
          motionMode: cur.params.motionMode,
          smoothMotion: cur.params.smoothMotion,
          autoTune: cur.params.autoTune,
          autoAi: cur.params.autoAi,
          lutEnabled: cur.params.lutEnabled,
          lutId: cur.params.lutId,
          lutStrength: cur.params.lutStrength,
          textureEnabled: cur.params.textureEnabled,
          textureOpacity: cur.params.textureOpacity,
          textureBlend: cur.params.textureBlend,
          textureScale: cur.params.textureScale
        });
        setActiveConfigPatch({
          presetId: preset.id,
          params: nextParams,
          enabled: preset.id !== 'neutral' ? true : cur.enabled
        });
        syncAllUI();
        await sendLivePreview();
        await saveStateNow();
      });

      if (isCustom) {
        const del = el('button', {
          type: 'button', className: 'preset-delete',
          title: `Delete ${preset.name}`, 'aria-label': `Delete ${preset.name}`, text: '×'
        });
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          state.customPresets = (state.customPresets || []).filter((p) => p.id !== preset.id);
          if (state.activePresetId === preset.id) state.activePresetId = '';
          syncAllUI();
          await saveStateNow();
        });
        card.appendChild(del);
      }
      presetGrid.appendChild(card);
    }
  }

  function makeSliderRow(key) {
    const c = SLIDER_META.get(key);
    if (!c) return null;
    const id = `sl-${c.key}`;
    const valEl = el('span', { className: 'slider-value', text: formatParam(c.def, c.fmt) });
    const input = el('input', {
      type: 'range', id,
      className: c.fmt === 'deg' ? 'grade-slider hue-slider' : 'grade-slider',
      min: String(c.min), max: String(c.max), step: String(c.step), value: String(c.def)
    });
    const labelEl = el('label', {
      className: 'slider-label', for: id, title: 'Double-click to reset', text: c.label
    });

    const resetOne = async () => {
      const cfg = getActiveConfig();
      cfg.params[c.key] = c.def;
      input.value = String(c.def);
      syncSliderVisual(input);
      valEl.textContent = formatParam(c.def, c.fmt);
      setActiveConfigPatch({ presetId: 'custom', params: cfg.params });
      updateGroupBadges();
      await sendLivePreview();
      await saveStateNow();
    };
    labelEl.addEventListener('dblclick', resetOne);
    input.addEventListener('dblclick', resetOne);

    input.addEventListener('input', () => {
      const num = Number(input.value);
      syncSliderVisual(input);
      const formatted = formatParam(num, c.fmt);
      valEl.textContent = formatted;
      input.setAttribute('aria-valuetext', formatted);
      const cfg = getActiveConfig();
      cfg.params[c.key] = num;
      setActiveConfigPatch({ presetId: 'custom', params: cfg.params });
      updateGroupBadges();
      sendLivePreview();
      scheduleSave();
    });

    sliderRefs.set(c.key, { input, valEl, def: c.def, fmt: c.fmt });
    return el('div', { className: 'slider-row' }, [
      el('div', { className: 'slider-meta' }, [labelEl, valEl]),
      input
    ]);
  }

  async function compressTextureFile(file) {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read image.'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Use PNG, JPG, or WebP.'));
      i.src = dataUrl;
    });
    const maxDim = 1024;
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (w > maxDim || h > maxDim) {
      const scale = maxDim / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return { name: (file.name || 'texture').slice(0, 36), dataUrl: c.toDataURL('image/webp', 0.86), width: w, height: h };
  }

  function buildTextureUploadBlock() {
    texToggleBtn = makeSwitch('Enable custom texture overlay', async () => {
      const cfg = getActiveConfig();
      if (!cfg.params.textureEnabled && !state.textureLayer?.dataUrl) {
        if (texFeedbackEl) { texFeedbackEl.textContent = 'Upload an image first.'; texFeedbackEl.classList.add('error'); }
        return;
      }
      cfg.params.textureEnabled = !cfg.params.textureEnabled;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    texMetaEl = el('p', { className: 'hint', text: 'No image overlay.' });
    texFeedbackEl = el('div', { className: 'feedback', role: 'status', 'aria-live': 'polite' });

    const texFileInput = el('input', {
      type: 'file', accept: 'image/png,image/jpeg,image/webp',
      className: 'visually-hidden', id: 'texture-file-input'
    });
    async function handleTex(file) {
      if (!file) return;
      try {
        const comp = await compressTextureFile(file);
        state.textureLayer = comp;
        const cfg = getActiveConfig();
        cfg.params.textureEnabled = true;
        setActiveConfigPatch({ params: cfg.params });
        await saveStateNow();
        syncAllUI();
        await sendLivePreview();
        texFeedbackEl.classList.remove('error');
        texFeedbackEl.textContent = `Loaded "${comp.name}"`;
      } catch (err) {
        texFeedbackEl.classList.add('error');
        texFeedbackEl.textContent = err.message || 'Upload failed.';
      }
    }
    texFileInput.addEventListener('change', async () => { await handleTex(texFileInput.files?.[0]); texFileInput.value = ''; });

    const texDrop = el('label', { className: 'dropzone', for: 'texture-file-input' }, [
      el('span', { className: 'dropzone-title', text: '+ Upload Texture Image' }),
      el('span', { className: 'dropzone-sub', text: 'Paper, dust, rain bokeh, halftone (PNG/JPG/WebP)' }),
      texFileInput
    ]);
    texDrop.addEventListener('dragover', (e) => { e.preventDefault(); texDrop.classList.add('dragover'); });
    texDrop.addEventListener('dragleave', () => texDrop.classList.remove('dragover'));
    texDrop.addEventListener('drop', async (e) => { e.preventDefault(); texDrop.classList.remove('dragover'); await handleTex(e.dataTransfer?.files?.[0]); });

    texBlendSelect = el('select', { className: 'select-input', 'aria-label': 'Texture blend mode' }, [
      el('option', { value: '0', text: 'Soft Light (paper / grain)' }),
      el('option', { value: '1', text: 'Overlay (stronger)' }),
      el('option', { value: '2', text: 'Screen (dust / rain / bokeh)' }),
      el('option', { value: '3', text: 'Multiply (scratches)' })
    ]);
    texBlendSelect.addEventListener('change', async () => {
      const cfg = getActiveConfig();
      cfg.params.textureBlend = Number(texBlendSelect.value);
      setActiveConfigPatch({ params: cfg.params });
      await sendLivePreview();
      await saveStateNow();
    });

    texOpacityVal = el('span', { className: 'slider-value', text: '30%' });
    texOpacitySlider = el('input', { type: 'range', id: 'tex-op', className: 'grade-slider', min: '0', max: '1', step: '0.01', value: '0.3' });
    texOpacitySlider.addEventListener('input', () => {
      const v = Number(texOpacitySlider.value);
      syncSliderVisual(texOpacitySlider);
      texOpacityVal.textContent = `${Math.round(v * 100)}%`;
      const cfg = getActiveConfig();
      cfg.params.textureOpacity = v;
      setActiveConfigPatch({ params: cfg.params });
      sendLivePreview();
      scheduleSave();
    });

    texScaleVal = el('span', { className: 'slider-value', text: '1.00×' });
    texScaleSlider = el('input', { type: 'range', id: 'tex-sc', className: 'grade-slider', min: '0.5', max: '3', step: '0.05', value: '1' });
    texScaleSlider.addEventListener('input', () => {
      const v = Number(texScaleSlider.value);
      syncSliderVisual(texScaleSlider);
      texScaleVal.textContent = `${v.toFixed(2)}×`;
      const cfg = getActiveConfig();
      cfg.params.textureScale = v;
      setActiveConfigPatch({ params: cfg.params });
      sendLivePreview();
      scheduleSave();
    });

    const clearBtn = el('button', { type: 'button', className: 'btn btn-danger', text: 'Clear' });
    clearBtn.addEventListener('click', async () => {
      state.textureLayer = null;
      const cfg = getActiveConfig();
      cfg.params.textureEnabled = false;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    return el('div', { style: 'display:flex;flex-direction:column;gap:7px;margin-top:4px;border-top:1px solid var(--border);padding-top:8px;' }, [
      el('div', { className: 'row-between' }, [
        el('span', { className: 'sub-label', style: 'margin:0;', text: 'Custom Image Layer' }),
        texToggleBtn
      ]),
      texDrop,
      texBlendSelect,
      el('div', { className: 'slider-row' }, [el('div', { className: 'slider-meta' }, [el('label', { className: 'slider-label', for: 'tex-op', text: 'Opacity' }), texOpacityVal]), texOpacitySlider]),
      el('div', { className: 'slider-row' }, [el('div', { className: 'slider-meta' }, [el('label', { className: 'slider-label', for: 'tex-sc', text: 'Tile Scale' }), texScaleVal]), texScaleSlider]),
      el('div', { className: 'row-between' }, [texMetaEl, clearBtn]),
      texFeedbackEl
    ]);
  }

  function buildTunePanel() {
    const inner = el('div', { className: 'panel-inner' });
    inner.appendChild(el('p', { className: 'hint', text: 'Double-click any slider label to reset it. Expand only what you need.' }));

    for (const grp of TUNE_GROUPS) {
      const countEl = el('span', { className: 'group-count', hidden: true, text: '0' });
      groupCountEls.set(grp.id, countEl);

      const resetBtn = el('button', { type: 'button', className: 'btn', text: 'Reset' });
      resetBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cfg = getActiveConfig();
        for (const sec of grp.sections) {
          for (const k of sec.keys) {
            const meta = SLIDER_META.get(k);
            if (meta) cfg.params[k] = meta.def;
          }
        }
        setActiveConfigPatch({ presetId: 'custom', params: cfg.params });
        syncAllUI();
        await sendLivePreview();
        await saveStateNow();
      });

      const body = el('div', { className: 'tune-body' });
      for (const sec of grp.sections) {
        if (sec.title) body.appendChild(el('span', { className: 'sub-label', text: sec.title }));
        for (const k of sec.keys) {
          const row = makeSliderRow(k);
          if (row) body.appendChild(row);
        }
      }
      if (grp.hasTextureUpload) body.appendChild(buildTextureUploadBlock());

      const det = el('details', { className: 'tune-group', open: grp.openDefault ? '' : null }, [
        el('summary', {}, [
          el('span', { className: 'summary-left' }, [
            el('span', { className: 'chev', 'aria-hidden': 'true', text: '▸' }),
            el('span', { text: grp.title })
          ]),
          el('span', { className: 'summary-right' }, [countEl, resetBtn])
        ]),
        body
      ]);
      inner.appendChild(det);
    }

    return inner;
  }

  function updateGroupBadges() {
    const cfg = getActiveConfig();
    for (const grp of TUNE_GROUPS) {
      const badge = groupCountEls.get(grp.id);
      if (!badge) continue;
      let changed = 0;
      for (const sec of grp.sections) {
        for (const k of sec.keys) {
          const meta = SLIDER_META.get(k);
          if (!meta) continue;
          const val = Number(cfg.params[k] ?? meta.def);
          if (Math.abs(val - meta.def) > 0.004) changed++;
        }
      }
      if (grp.hasTextureUpload && cfg.params.textureEnabled) changed++;
      badge.textContent = String(changed);
      badge.hidden = changed === 0;
    }
  }

  function buildFilesPanel() {
    lutToggleBtn = makeSwitch('Enable 3D LUT', async () => {
      const cfg = getActiveConfig();
      if (!cfg.params.lutEnabled && !(state.luts || []).length) {
        showFeedback('Import a .cube file first.', true);
        return;
      }
      cfg.params.lutEnabled = !cfg.params.lutEnabled;
      if (cfg.params.lutEnabled && !cfg.params.lutId && state.luts.length > 0) cfg.params.lutId = state.luts[0].id;
      setActiveConfigPatch({ params: cfg.params });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
    });

    lutStrengthVal = el('span', { className: 'slider-value', text: '100%' });
    lutStrengthSlider = el('input', { type: 'range', id: 'lut-strength', className: 'grade-slider', min: '0', max: '1', step: '0.01', value: '1' });
    lutStrengthSlider.addEventListener('input', () => {
      const val = Number(lutStrengthSlider.value);
      syncSliderVisual(lutStrengthSlider);
      lutStrengthVal.textContent = `${Math.round(val * 100)}%`;
      const cfg = getActiveConfig();
      cfg.params.lutStrength = val;
      setActiveConfigPatch({ params: cfg.params });
      sendLivePreview();
      scheduleSave();
    });

    const fileInput = el('input', { type: 'file', accept: '.cube', className: 'visually-hidden', id: 'lut-file-input' });
    async function handleLut(file) {
      if (!file) return;
      try {
        const lut = parseCube(await file.text(), file.name);
        state.luts = [...(state.luts || []), lut];
        const cfg = getActiveConfig();
        cfg.params.lutId = lut.id;
        cfg.params.lutEnabled = true;
        setActiveConfigPatch({ params: cfg.params });
        await saveStateNow();
        syncAllUI();
        await sendLivePreview();
        showFeedback(`Loaded "${lut.name}" (${lut.size}³)`);
      } catch (err) {
        showFeedback(err.message || 'Invalid .cube file.', true);
      }
    }
    fileInput.addEventListener('change', async () => { await handleLut(fileInput.files?.[0]); fileInput.value = ''; });

    const dropzone = el('label', { className: 'dropzone', for: 'lut-file-input' }, [
      el('span', { className: 'dropzone-title', text: '+ Import 3D .cube LUT' }),
      el('span', { className: 'dropzone-sub', text: 'DaVinci Resolve / Adobe .cube (2³–65³)' }),
      fileInput
    ]);
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', async (e) => { e.preventDefault(); dropzone.classList.remove('dragover'); await handleLut(e.dataTransfer?.files?.[0]); });

    lutListEl = el('div', { className: 'lut-list' });
    feedbackEl = el('div', { className: 'feedback', role: 'status', 'aria-live': 'polite' });

    const builtinGrid = el('div', { className: 'lut-presets' }, BUILTIN_LUTS.map((item) => {
      const btn = el('button', { type: 'button', className: 'btn lut-chip', title: `Load ${item.name} (${item.hint})` }, [
        el('span', { text: item.name }),
        el('span', { className: 'lut-chip-sub', text: item.hint })
      ]);
      btn.addEventListener('click', async () => {
        try {
          let existing = (state.luts || []).find((l) => l.id === item.id);
          if (!existing) {
            const url = chrome.runtime.getURL(`vendor/film-luts/${item.file}`);
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const parsed = parseCube(await resp.text(), item.name);
            existing = { ...parsed, id: item.id, name: item.name };
            state.luts = [...(state.luts || []), existing];
          }
          const cfg = getActiveConfig();
          cfg.params.lutId = existing.id;
          cfg.params.lutEnabled = true;
          if (cfg.params.lutStrength > 0.75) cfg.params.lutStrength = 0.4;
          setActiveConfigPatch({ params: cfg.params, enabled: true });
          await saveStateNow();
          syncAllUI();
          await sendLivePreview();
          showFeedback(`Active: ${item.name} (${Math.round(cfg.params.lutStrength * 100)}%)`);
        } catch (err) {
          showFeedback(`LUT load failed: ${err.message}`, true);
        }
      });
      return btn;
    }));

    const lutCard = el('div', { className: 'card' }, [
      el('div', { className: 'card-head' }, [
        el('h2', { className: 'section-heading', text: '3D Color LUTs' }),
        lutToggleBtn
      ]),
      el('span', { className: 'sub-label', style: 'margin:0;', text: 'Built-In Film Stocks (MIT)' }),
      builtinGrid,
      dropzone,
      el('div', { className: 'slider-row' }, [
        el('div', { className: 'slider-meta' }, [el('label', { className: 'slider-label', for: 'lut-strength', text: 'Strength' }), lutStrengthVal]),
        lutStrengthSlider
      ]),
      lutListEl,
      feedbackEl
    ]);

    engineSelect = el('select', { className: 'select-input', 'aria-label': 'Rendering engine' }, [
      el('option', { value: 'auto', text: 'Auto (GPU WebGL2, CSS fallback)' }),
      el('option', { value: 'webgl2', text: 'Force GPU WebGL2' }),
      el('option', { value: 'css', text: 'Lightweight CSS only' })
    ]);
    engineSelect.addEventListener('change', async () => {
      state.engineMode = engineSelect.value;
      await sendLivePreview();
      await saveStateNow();
      showFeedback(`Engine: ${state.engineMode}`);
    });

    const exportBtn = el('button', { type: 'button', className: 'btn', text: 'Export' });
    exportBtn.addEventListener('click', () => {
      const payload = JSON.stringify({ version: 1, customPresets: state.customPresets || [], profilesByHost: state.profilesByHost || {} }, null, 2);
      const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'cinegrade-presets.json'; a.click();
      URL.revokeObjectURL(url);
      showFeedback('Exported cinegrade-presets.json');
    });

    const importInput = el('input', { type: 'file', accept: '.json', className: 'visually-hidden', id: 'import-presets-input' });
    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (Array.isArray(parsed.customPresets)) state.customPresets = parsed.customPresets;
        if (parsed.profilesByHost && typeof parsed.profilesByHost === 'object') {
          state.profilesByHost = { ...state.profilesByHost, ...parsed.profilesByHost };
        }
        await saveStateNow();
        syncAllUI();
        showFeedback('Imported presets');
      } catch (err) {
        showFeedback(`Import failed: ${err.message}`, true);
      }
      importInput.value = '';
    });
    const importBtn = el('label', { className: 'btn', for: 'import-presets-input', text: 'Import' });
    importBtn.appendChild(importInput);

    const resetAllBtn = el('button', { type: 'button', className: 'btn btn-danger', text: 'Reset All' });
    resetAllBtn.addEventListener('click', async () => {
      setActiveConfigPatch({ presetId: 'neutral', params: { ...DEFAULT_PARAMS } });
      syncAllUI();
      await sendLivePreview();
      await saveStateNow();
      showFeedback('Reset to original.');
    });

    const gearCard = el('div', { className: 'card' }, [
      el('h2', { className: 'section-heading', text: 'Engine & Backup' }),
      engineSelect,
      el('div', { className: 'row-between' }, [
        el('div', { style: 'display:flex;gap:6px;' }, [exportBtn, importBtn]),
        resetAllBtn
      ]),
      el('p', { className: 'hint', text: 'Netflix, Prime & Hotstar use DRM that blocks pixel shaders in all browsers. Everything runs locally on your GPU.' })
    ]);

    return el('div', { className: 'panel-inner' }, [lutCard, gearCard]);
  }

  function renderLutList() {
    if (!lutListEl) return;
    lutListEl.textContent = '';
    const luts = state.luts || [];
    const cfg = getActiveConfig();
    if (luts.length === 0) {
      lutListEl.appendChild(el('p', { className: 'hint', text: 'No LUTs imported yet.' }));
      return;
    }
    for (const lut of luts) {
      const active = cfg.params.lutEnabled && cfg.params.lutId === lut.id;
      const item = el('div', { className: 'lut-item', dataset: { active: active ? 'true' : 'false' } });
      const info = el('div', { className: 'lut-info' }, [
        el('div', { className: 'lut-name', text: active ? `● ${lut.name}` : lut.name }),
        el('div', { className: 'lut-meta', text: `${lut.size}³ 3D LUT` })
      ]);
      info.addEventListener('click', async () => {
        const cur = getActiveConfig();
        cur.params.lutId = lut.id; cur.params.lutEnabled = true;
        setActiveConfigPatch({ params: cur.params });
        syncAllUI(); await sendLivePreview(); await saveStateNow();
      });
      const del = el('button', { type: 'button', className: 'btn btn-danger', text: '×', 'aria-label': `Remove ${lut.name}` });
      del.addEventListener('click', async () => {
        state.luts = state.luts.filter((l) => l.id !== lut.id);
        const cur = getActiveConfig();
        if (cur.params.lutId === lut.id) {
          cur.params.lutId = state.luts[0]?.id || '';
          cur.params.lutEnabled = false;
          setActiveConfigPatch({ params: cur.params });
        }
        syncAllUI(); await sendLivePreview(); await saveStateNow();
      });
      item.append(info, del);
      lutListEl.appendChild(item);
    }
  }

  function renderTelemetry() {
    if (!statusBadge || !metricsEl) return;
    const t = siteTelemetry || {};
    statusBadge.dataset.state = t.mode || 'no-video';

    if (t.mode === 'webgl2' && t.width > 0) {
      const aiName =
        t.activeCnn === 'gan_uul' ? 'AI GAN' :
        t.activeCnn === 'vl' ? 'AI Best' :
        t.activeCnn === 'm' ? 'AI Daily' :
        t.activeCnn === 's' ? 'AI Fast' :
        'GPU Active';
      const upTag =
        !t.upscaled ? '' :
        t.activeUpscaler === 'artcnn_dn' ? ' · ArtCNN DN' :
        t.activeUpscaler === 'artcnn' ? ' · ArtCNN' :
        ' · 2×';
      const motionTag =
        t.motionStatus === 'loading' ? ' · Loading FG2…' :
        t.motionStatus === 'ready' && t.motionDriven ? ` · FG2 ${Math.round(t.motionFactor || 2)}×` :
        t.interpolated ? ' · 48p' : '';
      statusBadge.textContent = `▲ ${aiName}${upTag}${motionTag}`;
      const res = t.upscaled && t.outWidth ? `${t.outWidth}×${t.outHeight}` : `${t.width}×${t.height}`;
      metricsEl.textContent = `${res} · ${t.fps} fps`;
    } else {
      const map = { css: '◆ CSS Mode', drm: '✕ DRM Blocked', idle: '○ Bypassed', 'no-video': '○ No Video' };
      statusBadge.textContent = map[t.mode] || '○ Idle';
      metricsEl.textContent = t.width > 0 ? `${t.width}×${t.height}` : '—';
    }

    if (t.motionStatus === 'error' && t.motionError) {
      noticeBar.hidden = false;
      noticeBar.textContent = `AI Motion: ${t.motionError}`;
    } else if (t.reason && (t.mode === 'css' || t.mode === 'drm' || (t.mode === 'no-video' && activeTab?.url))) {
      noticeBar.hidden = false;
      noticeBar.textContent = t.reason;
    } else {
      noticeBar.hidden = true;
    }

    if (hostLabel) {
      hostLabel.textContent = activeHost
        ? (hasSiteProfile() ? `${activeHost} · Pinned` : activeHost)
        : 'Video Enhancer';
    }
    if (siteProfileBtn) {
      siteProfileBtn.textContent = hasSiteProfile() ? 'Pinned ✓' : 'Pin Site';
      siteProfileBtn.disabled = !activeHost;
    }

    if (autoReadoutEl) {
      const cfg = getActiveConfig();
      const wantAuto = Boolean(cfg.params.autoTune || cfg.params.autoAi);
      if (!wantAuto) {
        autoReadoutEl.hidden = true;
      } else if (t.autoCorsBlocked) {
        autoReadoutEl.hidden = false;
        autoReadoutEl.textContent = 'CORS stream — Auto Director unavailable';
      } else if (t.autoSummary) {
        autoReadoutEl.hidden = false;
        autoReadoutEl.textContent = t.autoSummary;
      } else {
        autoReadoutEl.hidden = false;
        autoReadoutEl.textContent = 'Analyzing show… (press Play)';
      }
    }
  }

  function syncAllUI() {
    const cfg = getActiveConfig();
    setSwitchState(masterBtn, cfg.enabled);
    setSwitchState(compareBtn, cfg.params.compareEnabled);
    setSwitchState(lutToggleBtn, cfg.params.lutEnabled);
    setSwitchState(texToggleBtn, cfg.params.textureEnabled);

    if (wipeDrawer) wipeDrawer.hidden = !cfg.params.compareEnabled;
    if (compareSlider) {
      compareSlider.value = String(cfg.params.compareSplit);
      syncSliderVisual(compareSlider);
      compareVal.textContent = `${Math.round(cfg.params.compareSplit)}%`;
    }

    const modeVal = Math.round(cfg.params.cnnMode || 0);
    for (const b of qualityBtns) {
      b.setAttribute('aria-pressed', Number(b.dataset.mode) === modeVal ? 'true' : 'false');
    }

    if (upscalePill) {
      const on = Boolean(cfg.params.upscaleX2);
      upscalePill.setAttribute('aria-pressed', on ? 'true' : 'false');
      upscalePill.querySelector('.pill-state').textContent = on ? 'ON' : 'OFF';
      if (upscalerRow) upscalerRow.hidden = !on;
    }
    const upVal = Math.round(cfg.params.upscalerMode || 0);
    for (const b of upscalerBtns) {
      b.setAttribute('aria-pressed', Number(b.dataset.upscaler) === upVal ? 'true' : 'false');
    }
    if (clampPill) {
      const on = Boolean(cfg.params.clampHighlights);
      clampPill.setAttribute('aria-pressed', on ? 'true' : 'false');
      clampPill.querySelector('.pill-state').textContent = on ? 'ON' : 'OFF';
    }
    const motionVal = Math.round(cfg.params.motionMode || 0);
    for (const b of motionBtns) {
      b.setAttribute('aria-pressed', Number(b.dataset.motion) === motionVal ? 'true' : 'false');
    }
    if (autoTunePill) {
      const on = Boolean(cfg.params.autoTune);
      autoTunePill.setAttribute('aria-pressed', on ? 'true' : 'false');
      autoTunePill.querySelector('.pill-state').textContent = on ? 'ON' : 'OFF';
    }
    if (autoAiPill) {
      const on = Boolean(cfg.params.autoAi);
      autoAiPill.setAttribute('aria-pressed', on ? 'true' : 'false');
      autoAiPill.querySelector('.pill-state').textContent = on ? 'ON' : 'OFF';
    }

    if (lutStrengthSlider) {
      lutStrengthSlider.value = String(cfg.params.lutStrength);
      syncSliderVisual(lutStrengthSlider);
      lutStrengthVal.textContent = `${Math.round(cfg.params.lutStrength * 100)}%`;
    }
    if (engineSelect) engineSelect.value = state.engineMode || 'auto';

    if (texOpacitySlider) {
      texOpacitySlider.value = String(cfg.params.textureOpacity);
      syncSliderVisual(texOpacitySlider);
      texOpacityVal.textContent = `${Math.round(cfg.params.textureOpacity * 100)}%`;
    }
    if (texScaleSlider) {
      texScaleSlider.value = String(cfg.params.textureScale);
      syncSliderVisual(texScaleSlider);
      texScaleVal.textContent = `${Number(cfg.params.textureScale).toFixed(2)}×`;
    }
    if (texBlendSelect) texBlendSelect.value = String(Math.round(cfg.params.textureBlend));
    if (texMetaEl) {
      texMetaEl.textContent = state.textureLayer?.name
        ? `${state.textureLayer.name}`
        : 'No image overlay.';
    }

    for (const [key, ref] of sliderRefs.entries()) {
      const val = cfg.params[key] ?? ref.def;
      ref.input.value = String(val);
      syncSliderVisual(ref.input);
      const formatted = formatParam(val, ref.fmt);
      ref.valEl.textContent = formatted;
      ref.input.setAttribute('aria-valuetext', formatted);
    }

    updateGroupBadges();
    renderPresetGrid();
    renderLutList();
    renderTelemetry();
  }

  async function init() {
    buildShell();
    try {
      const stored = await chrome.storage.local.get(STORAGE_KEY);
      if (stored && stored[STORAGE_KEY]) {
        state = { ...structuredClone(DEFAULT_STATE), ...stored[STORAGE_KEY] };
      }
    } catch {
      // fallback
    }
    await pingActiveTab();
    syncAllUI();

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
      if (Date.now() - lastLocalWriteAt < 250) return;
      state = { ...structuredClone(DEFAULT_STATE), ...changes[STORAGE_KEY].newValue };
      syncAllUI();
    });

    pingTimer = setInterval(pingActiveTab, 1200);
    window.addEventListener('pagehide', () => clearInterval(pingTimer));
    if (isSidePanel && chrome.tabs?.onActivated) {
      chrome.tabs.onActivated.addListener(() => pingActiveTab());
      chrome.tabs.onUpdated.addListener((_id, info) => {
        if (info.status === 'complete') pingActiveTab();
      });
    }
  }

  init();
})();
