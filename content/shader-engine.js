/* CineGrade v1.5.0 Real-Time WebGL2 Anime Compositor, Optical-Flow 48p & Color Engine.
 *
 * Multi-Pass WebGL2 (#version 300 es) Pipeline:
 *   - Optional Bright-Pass + Separable Gaussian Blur (1/4-res FBO) -> Bloom & Film Halation
 *   - Optional Full-Range Separable Gaussian Blur (1/4-res FBO)   -> DoG Depth Clarity & Light Wrap
 *   - Final Screen Composite Pass:
 *       1. Optical Edge Chromatic Fringe (radial theatrical lens dispersion)
 *       2. Edge-preserving bilateral-lite Denoise
 *       3. Deband + triangular-PDF anti-banding dither
 *       4. Osher-Rudin Shock Filter (Anime4K-inspired ink line restoration / thinning)
 *       5. Sobel + dark-ridge Ink Line Darkening (restores faded classic cel lines)
 *       6. Contrast-Adaptive Sharpening (CAS-inspired 5-tap)
 *       7. Difference-of-Gaussians Local Depth Clarity
 *       8. White Balance (linear-light), Exposure, Blacks/Shadows/Highlights/Whites, S-curve, Gamma
 *       9. Luma-preserving Split Toning, Skin-friendly Vibrance & Saturation
 *      10. Native WebGL2 3D .cube LUT (sampler3D, trilinear filtered)
 *      11. Sunlit Light Wrap / Atmosphere, Bloom & red-amber Film Halation
 *      12. Procedural Genga / Cel Paper Texture Layer (Soft Light)
 *      13. Custom User Image Texture Layer (PNG/JPG/WebP: Soft Light / Overlay / Screen / Multiply)
 *      14. Soft Highlight Rolloff, Vignette, Luminance-Weighted Film Grain
 *      15. Optional 2.39:1 Letterbox & A/B Split Compare Wipe
 */
(() => {
  if (globalThis.CINEGRADE_ENGINE) return;

  const VERT_SRC = `#version 300 es
  in vec2 aPos;
  out vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }`;

  const BRIGHT_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uVideo;
  uniform vec2 uTexel;
  uniform float uThreshold;
  out vec4 outColor;

  void main() {
    vec3 c0 = texture(uVideo, vUv + uTexel * vec2(-0.5, -0.5)).rgb;
    vec3 c1 = texture(uVideo, vUv + uTexel * vec2( 0.5, -0.5)).rgb;
    vec3 c2 = texture(uVideo, vUv + uTexel * vec2(-0.5,  0.5)).rgb;
    vec3 c3 = texture(uVideo, vUv + uTexel * vec2( 0.5,  0.5)).rgb;
    vec3 col = (c0 + c1 + c2 + c3) * 0.25;
    if (uThreshold <= 0.001) {
      outColor = vec4(col, 1.0);
      return;
    }
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float soft = smoothstep(uThreshold - 0.12, uThreshold + 0.22, luma);
    outColor = vec4(col * soft, 1.0);
  }`;

  const BLUR_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uTex;
  uniform vec2 uDir;
  out vec4 outColor;

  void main() {
    vec3 sum = texture(uTex, vUv).rgb * 0.22702703;
    sum += texture(uTex, vUv + uDir * 1.38461538).rgb * 0.31621622;
    sum += texture(uTex, vUv - uDir * 1.38461538).rgb * 0.31621622;
    sum += texture(uTex, vUv + uDir * 3.23076923).rgb * 0.07027027;
    sum += texture(uTex, vUv - uDir * 3.23076923).rgb * 0.07027027;
    outColor = vec4(sum, 1.0);
  }`;

  // Anti-aliased 3x3 box downsample to normalized ~320px flow pyramid (kills 4K aliasing & codec noise)
  const DOWN_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uTex;
  uniform vec2 uStep; // 1 / flowSize * 0.33
  out vec4 outColor;

  void main() {
    vec3 sum = vec3(0.0);
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 uv = clamp(vUv + vec2(float(x), float(y)) * uStep, 0.0, 1.0);
        sum += texture(uTex, uv).rgb;
      }
    }
    outColor = vec4(sum * (1.0 / 9.0), 1.0);
  }`;

  // Hierarchical 3-stage block-matching optical flow (curr -> prev) on ~320px anti-aliased pyramid
  const FLOW_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uCurr;
  uniform sampler2D uPrev;
  uniform vec2 uFlowTexel; // 1 / (fw, fh)
  out vec4 outColor;

  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  float patchSad(vec2 uvC, vec2 uvP) {
    float err = 0.0;
    vec2 s = uFlowTexel;
    vec2 offs[5] = vec2[5](
      vec2(0.0, 0.0),
      vec2(-s.x, -s.y),
      vec2( s.x, -s.y),
      vec2(-s.x,  s.y),
      vec2( s.x,  s.y)
    );
    for (int i = 0; i < 5; i++) {
      float lc = dot(texture(uCurr, clamp(uvC + offs[i], 0.0, 1.0)).rgb, LUMA);
      float lp = dot(texture(uPrev, clamp(uvP + offs[i], 0.0, 1.0)).rgb, LUMA);
      err += abs(lc - lp);
    }
    return err * 0.2;
  }

  void main() {
    vec2 bestOff = vec2(0.0);
    float centerDiff = patchSad(vUv, vUv);
    // Small zero-motion bias locks static anime skies, walls & held faces rock-solid
    float bestErr = centerDiff;

    if (centerDiff < 0.012) {
      outColor = vec4(0.0, 0.0, centerDiff, centerDiff);
      return;
    }

    // Stage 1: coarse grid covering +-6 flow px (+-72 native px at 4K, +-27 px at 1440x1080)
    for (int y = -3; y <= 3; y++) {
      for (int x = -3; x <= 3; x++) {
        if (x == 0 && y == 0) continue;
        vec2 off = vec2(float(x * 2), float(y * 2)) * uFlowTexel;
        float e = patchSad(vUv, vUv + off) + 0.0045 + length(vec2(float(x), float(y))) * 0.0018;
        if (e < bestErr) {
          bestErr = e;
          bestOff = off;
        }
      }
    }

    // Stage 2: local refinement +-1 flow px around best coarse vector
    vec2 coarseOff = bestOff;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) continue;
        vec2 off = coarseOff + vec2(float(x), float(y)) * uFlowTexel;
        float e = patchSad(vUv, vUv + off) + (length(off) > 1e-5 ? 0.002 : 0.0);
        if (e < bestErr) {
          bestErr = e;
          bestOff = off;
        }
      }
    }

    // Stage 3: quarter-flow-px sub-pixel refinement (smooth slow camera pans)
    vec2 midOff = bestOff;
    for (int y = -1; y <= 1; y += 2) {
      for (int x = -1; x <= 1; x += 2) {
        vec2 off = midOff + vec2(float(x) * 0.35, float(y) * 0.35) * uFlowTexel;
        float e = patchSad(vUv, vUv + off) + (length(off) > 1e-5 ? 0.0015 : 0.0);
        if (e < bestErr) {
          bestErr = e;
          bestOff = off;
        }
      }
    }

    outColor = vec4(bestOff.x, bestOff.y, bestErr, centerDiff);
  }`;

  // Edge + confidence weighted 2-ring bilateral flow smoothing (keeps flat dark hair & walls coherent)
  const FLOW_SMOOTH_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uFlow;
  uniform sampler2D uCurr;
  uniform vec2 uFlowTexel;
  out vec4 outColor;

  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  void main() {
    vec4 center = texture(uFlow, vUv);
    float cLuma = dot(texture(uCurr, vUv).rgb, LUMA);
    float cConf = exp(-center.z * 12.0);
    vec2 sumV = center.xy * (1.8 * cConf);
    float sumErr = center.z * 1.8;
    float wSum = 1.8 * cConf;
    float errW = 1.8;

    // Inner 3x3 ring + outer cardinal/diagonal ring (radius 2)
    vec2 offs[16] = vec2[16](
      vec2(-1.0, -1.0), vec2(0.0, -1.0), vec2(1.0, -1.0),
      vec2(-1.0,  0.0),                  vec2(1.0,  0.0),
      vec2(-1.0,  1.0), vec2(0.0,  1.0), vec2(1.0,  1.0),
      vec2(-2.0, -2.0), vec2(0.0, -2.0), vec2(2.0, -2.0),
      vec2(-2.0,  0.0),                  vec2(2.0,  0.0),
      vec2(-2.0,  2.0), vec2(0.0,  2.0), vec2(2.0,  2.0)
    );
    for (int i = 0; i < 16; i++) {
      vec2 uv = clamp(vUv + offs[i] * uFlowTexel, 0.0, 1.0);
      vec4 f = texture(uFlow, uv);
      float nLuma = dot(texture(uCurr, uv).rgb, LUMA);
      float edgeW = exp(-abs(nLuma - cLuma) * 14.0) * (i < 8 ? 1.0 : 0.6);
      float w = edgeW * exp(-f.z * 12.0);
      sumV += f.xy * w;
      wSum += w;
      sumErr += f.z * edgeW;
      errW += edgeW;
    }
    vec2 smoothV = (wSum > 1e-4) ? (sumV / wSum) : center.xy;
    outColor = vec4(smoothV, sumErr / max(errW, 1e-4), center.w);
  }`;

  // Whole-frame GPU-only scene-cut & global chaos detector (1x1 output, zero CPU stall!)
  const SCENE_DIFF_FRAG = `#version 300 es
  precision highp float;
  uniform sampler2D uCurr;
  uniform sampler2D uPrev;
  uniform sampler2D uFlow;
  out vec4 outColor;

  void main() {
    float sumDiff = 0.0;
    float countChanged = 0.0;
    float sumErr = 0.0;
    float countHighErr = 0.0;
    const float TOTAL = 144.0; // 16 x 9 uniform frame grid

    for (int y = 0; y < 9; y++) {
      for (int x = 0; x < 16; x++) {
        vec2 uv = vec2((float(x) + 0.5) / 16.0, (float(y) + 0.5) / 9.0);
        vec3 c = texture(uCurr, uv).rgb;
        vec3 p = texture(uPrev, uv).rgb;
        float d = (abs(c.r - p.r) + abs(c.g - p.g) + abs(c.b - p.b)) * (1.0 / 3.0);
        sumDiff += d;
        if (d > 0.12) countChanged += 1.0;

        float ferr = texture(uFlow, uv).z;
        sumErr += ferr;
        if (ferr > 0.075) countHighErr += 1.0;
      }
    }
    outColor = vec4(sumDiff / TOTAL, countChanged / TOTAL, sumErr / TOTAL, countHighErr / TOTAL);
  }`;

  // Whole-frame cut-safe & divergence-safe bidirectional midpoint warp
  const INTERP_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uCurr;
  uniform sampler2D uPrev;
  uniform sampler2D uFlow;
  uniform sampler2D uSceneDiff;
  uniform vec2 uFlowTexel;
  uniform float uBlendT;
  out vec4 outColor;

  void main() {
    vec4 scene = texelFetch(uSceneDiff, ivec2(0, 0), 0);
    // Whole-frame hard cut / flash (eliminates patchwork bleed across cuts 100%!)
    if (scene.x > 0.12 || scene.y > 0.42) {
      outColor = texture(uCurr, vUv);
      return;
    }
    // Global chaotic motion (fast camera whip / strobe) -> hold entire frame crisp (no soup!)
    if (scene.z > 0.065 || scene.w > 0.30) {
      outColor = texture(uPrev, vUv);
      return;
    }

    vec4 f = texture(uFlow, vUv);
    vec2 flow = clamp(f.xy, vec2(-0.025), vec2(0.025));
    float flowErr = f.z;

    vec3 rawCurr = texture(uCurr, vUv).rgb;
    vec3 rawPrev = texture(uPrev, vUv).rgb;

    // Held cel / static area -> hold F0 razor-sharp
    float uvMove = length(flow);
    float rawDelta = length(rawCurr - rawPrev);
    if (uvMove < 0.0008 && rawDelta < 0.035) {
      outColor = vec4(rawPrev, 1.0);
      return;
    }

    // Flow divergence guard: kills shredded dark-hair / chaotic tip blobs!
    vec2 dOffX = vec2(uFlowTexel.x * 2.0, 0.0);
    vec2 dOffY = vec2(0.0, uFlowTexel.y * 2.0);
    vec2 fL = texture(uFlow, clamp(vUv - dOffX, 0.0, 1.0)).xy;
    vec2 fR = texture(uFlow, clamp(vUv + dOffX, 0.0, 1.0)).xy;
    vec2 fU = texture(uFlow, clamp(vUv - dOffY, 0.0, 1.0)).xy;
    vec2 fD = texture(uFlow, clamp(vUv + dOffY, 0.0, 1.0)).xy;
    float flowDiv = max(length(fR - fL), length(fD - fU));

    vec2 pPrev = clamp(vUv + flow * (1.0 - uBlendT), 0.0, 1.0);
    vec2 pCurr = clamp(vUv - flow * uBlendT, 0.0, 1.0);
    vec3 cPrev = texture(uPrev, pPrev).rgb;
    vec3 cCurr = texture(uCurr, pCurr).rgb;

    float warpErr = length(cPrev - cCurr);
    float trust = smoothstep(0.16, 0.025, warpErr)
                * smoothstep(0.09, 0.02, flowErr)
                * smoothstep(0.015, 0.005, flowDiv);
    vec3 mid = mix(cPrev, cCurr, uBlendT);

    // Uncertain/divergent pixels hold crisp F0 (never shreds hair, never jumps early to F1)
    outColor = vec4(mix(rawPrev, mid, trust), 1.0);
  }`;

  // Temporal anti-shimmer / line stabilization (eliminates classic-anime boil with zero motion ghosting)
  const STAB_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uCurr;
  uniform sampler2D uPrev;
  uniform float uStrength;
  out vec4 outColor;

  void main() {
    vec3 c = texture(uCurr, vUv).rgb;
    vec3 p = texture(uPrev, vUv).rgb;
    float diff = max(max(abs(c.r - p.r), abs(c.g - p.g)), abs(c.b - p.b));
    // Only blend tiny shimmer/boil deltas; real motion snaps 100% cleanly to current frame
    float calm = smoothstep(0.085, 0.012, diff);
    float w = clamp(uStrength * 0.58 * calm, 0.0, 0.58);
    outColor = vec4(mix(c, p, w), 1.0);
  }`;

  const GRADE_FRAG = `#version 300 es
  precision highp float;
  precision highp sampler3D;

  in vec2 vUv;
  out vec4 outColor;

  uniform sampler2D uVideo;
  uniform sampler2D uRawVideo;
  uniform sampler2D uBloom;
  uniform sampler2D uBlurBase;
  uniform sampler2D uCustomTex;
  uniform sampler3D uLut;

  uniform vec2 uVideoTexel;
  uniform vec2 uCanvasSize;
  uniform vec4 uUvRect;
  uniform float uTime;

  // Tone
  uniform float uExposure;
  uniform float uContrast;
  uniform float uHighlights;
  uniform float uShadows;
  uniform float uWhites;
  uniform float uBlacks;
  uniform float uGamma;

  // Color
  uniform float uTemperature;
  uniform float uTint;
  uniform float uSaturation;
  uniform float uVibrance;

  // Split Toning
  uniform float uShadowHue;
  uniform float uShadowSat;
  uniform float uHighlightHue;
  uniform float uHighlightSat;
  uniform float uSplitBalance;

  // Detail & Effects
  uniform float uSharpen;
  uniform float uDenoise;
  uniform float uDeband;
  uniform float uHalation;
  uniform float uBloomAmt;
  uniform float uVignette;
  uniform float uGrain;
  uniform float uLetterbox;

  // Anime Line & Compositor Layers
  uniform float uLineDarken;
  uniform float uLineThin;
  uniform float uClarity;
  uniform float uAtmosphere;
  uniform float uPaperTexture;
  uniform float uChromaFringe;
  uniform float uGodRays;
  uniform float uGodRayPos;

  // Custom Texture Layer
  uniform int uHasTexture;
  uniform float uTexOpacity;
  uniform int uTexBlend;
  uniform float uTexScale;

  // 3D LUT
  uniform int uHasLut;
  uniform float uLutSize;
  uniform float uLutStrength;
  uniform vec3 uLutMin;
  uniform vec3 uLutMax;

  // Compare
  uniform int uCompareEnabled;
  uniform float uCompareSplit;

  const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  // Soft fibrous genga / watercolor paper grain (mostly locked like real scanned cels)
  float paperGrain(vec2 fragPx) {
    float stepShift = floor(uTime * 6.0) * 0.37;
    vec2 p1 = fragPx * 0.42 + vec2(stepShift, -stepShift * 0.7);
    vec2 p2 = vec2(fragPx.x * 0.14, fragPx.y * 0.58) + vec2(-stepShift * 0.4, stepShift);
    float n1 = valueNoise(p1);
    float n2 = valueNoise(p2);
    float fine = hash12(fragPx * 0.9 + vec2(floor(uTime * 12.0) * 3.1, 0.0));
    return clamp(n1 * 0.46 + n2 * 0.34 + fine * 0.2, 0.0, 1.0);
  }

  vec3 blendSoftLight(vec3 base, vec3 blend) {
    vec3 lo = 2.0 * base * blend + base * base * (1.0 - 2.0 * blend);
    vec3 hi = sqrt(max(base, 0.0)) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend);
    return mix(lo, hi, step(0.5, blend));
  }

  vec3 blendOverlay(vec3 base, vec3 blend) {
    vec3 lo = 2.0 * base * blend;
    vec3 hi = 1.0 - 2.0 * (1.0 - base) * (1.0 - blend);
    return mix(lo, hi, step(0.5, base));
  }

  vec3 applyBlend(vec3 base, vec3 tex, int mode) {
    if (mode == 1) return blendOverlay(base, tex);
    if (mode == 2) return 1.0 - (1.0 - base) * (1.0 - tex); // Screen
    if (mode == 3) return base * tex;                         // Multiply
    return blendSoftLight(base, tex);                         // Soft Light
  }

  vec3 hueToRgb(float hDeg) {
    float h = fract(hDeg / 360.0) * 6.0;
    return clamp(abs(mod(h + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  }

  vec3 applyWhiteBalance(vec3 c, float temp, float tint) {
    float lumIn = dot(c, LUMA);
    vec3 wb = vec3(
      1.0 + temp * 0.18 + tint * 0.05,
      1.0 - tint * 0.11,
      1.0 - temp * 0.18 + tint * 0.05
    );
    vec3 outC = max(c * wb, 0.0);
    float lumOut = max(dot(outC, LUMA), 1e-5);
    return mix(outC, outC * (lumIn / lumOut), 0.35);
  }

  vec3 applyTone(vec3 c) {
    // Note: photographic EV exposure is applied in linear light right next to White Balance.
    float lBase = clamp(dot(c, LUMA), 0.0, 1.0);
    // Luma-masked blacks/whites prevent hue skew on bright peachy skin tones (R > G > B)
    c += uBlacks * 0.25 * (1.0 - smoothstep(0.0, 0.45, lBase));
    c += uWhites * 0.32 * smoothstep(0.5, 1.0, lBase);
    c = clamp(c, 0.0, 1.5);

    float l = clamp(dot(c, LUMA), 0.0, 1.0);
    float shadowMask = pow(1.0 - l, 2.1);
    float highMask = pow(l, 2.0);
    c *= 1.0 + uShadows * 0.55 * shadowMask;
    c *= 1.0 + uHighlights * 0.42 * highMask;
    c = clamp(c, 0.0, 1.4);

    if (abs(uContrast) > 0.001) {
      vec3 c01 = clamp(c, 0.0, 1.0);
      float lum01 = clamp(dot(c01, LUMA), 0.0, 1.0);
      if (uContrast > 0.0) {
        // Hue-preserving luminance S-curve (keeps anime skin peachy instead of chalky yellow!)
        float lumS = lum01 * lum01 * (3.0 - 2.0 * lum01);
        float lumP = pow(max(lum01, 0.0), 1.0 + uContrast * 0.18);
        float lumTarget = mix(lumS, lumP, 0.18);
        vec3 lumaScaled = c01 * (lumTarget / max(lum01, 1e-4));
        c = mix(c, lumaScaled, uContrast);
      } else {
        c = mix(c, vec3(0.5) + (c - vec3(0.5)) * (1.0 + uContrast * 0.55), 1.0);
      }
    }

    c = pow(max(c, 0.0), vec3(1.0 / max(uGamma, 0.2)));
    return clamp(c, 0.0, 1.25);
  }

  vec3 applySplitTone(vec3 c) {
    if (uShadowSat <= 0.001 && uHighlightSat <= 0.001) return c;
    float l = clamp(dot(c, LUMA), 0.0, 1.0);
    float pivot = clamp(0.5 + uSplitBalance * 0.28, 0.15, 0.85);
    // Keep pure blacks & pure whites neutral (prevents yellow bandages/eyes & tinted ink lines)
    float sGuard = smoothstep(0.0, 0.16, l);
    float hGuard = smoothstep(1.0, 0.68, l);
    float sW = smoothstep(pivot + 0.18, 0.0, l) * sGuard * uShadowSat * 0.28;
    float hW = smoothstep(pivot - 0.18, 1.0, l) * hGuard * uHighlightSat * 0.28;

    vec3 sCol = hueToRgb(uShadowHue) - 0.5;
    vec3 hCol = hueToRgb(uHighlightHue) - 0.5;

    float lumIn = dot(c, LUMA);
    vec3 tinted = clamp(c + sCol * sW + hCol * hW, 0.0, 1.2);
    float lumOut = max(dot(tinted, LUMA), 1e-5);
    return mix(tinted, tinted * (lumIn / lumOut), 0.6);
  }

  vec3 applyVibranceSat(vec3 c) {
    float l = dot(c, LUMA);
    float maxC = max(c.r, max(c.g, c.b));
    float minC = min(c.r, min(c.g, c.b));
    float sat = maxC - minC;
    float skinMask = smoothstep(0.0, 0.12, c.r - c.b) * smoothstep(0.0, 0.08, c.r - c.g);
    // Stronger skin protection (0.85) prevents chalky/orange anime face shifts
    float vibAmt = uVibrance * (1.0 - sat) * (1.0 - 0.85 * skinMask);
    c = mix(vec3(l), c, max(0.0, 1.0 + vibAmt));
    c = mix(vec3(l), c, max(0.0, uSaturation));
    return clamp(c, 0.0, 1.2);
  }

  vec3 sampleWithChroma(vec2 uv) {
    if (uChromaFringe <= 0.001) return texture(uVideo, uv).rgb;
    vec2 centered = vUv - 0.5;
    float r2 = dot(centered, centered);
    float edgeMask = smoothstep(0.04, 0.42, r2);
    vec2 shift = centered * uVideoTexel * (uChromaFringe * 4.5 * edgeMask);
    float r = texture(uVideo, uv + shift).r;
    float g = texture(uVideo, uv).g;
    float b = texture(uVideo, uv - shift).b;
    return vec3(r, g, b);
  }

  vec3 sampleAnimeAndDetail(vec2 uv) {
    vec3 c = texture(uVideo, uv).rgb;
    vec3 cRaw = c;
    bool anySpatial = (
      uDenoise > 0.001 || uDeband > 0.001 || uSharpen > 0.001 ||
      uLineThin > 0.001 || uLineDarken > 0.001
    );
    if (!anySpatial) return c;

    vec2 tx = uVideoTexel;
    vec3 n  = texture(uVideo, uv + vec2(0.0, -tx.y)).rgb;
    vec3 s  = texture(uVideo, uv + vec2(0.0,  tx.y)).rgb;
    vec3 w  = texture(uVideo, uv + vec2(-tx.x, 0.0)).rgb;
    vec3 e  = texture(uVideo, uv + vec2( tx.x, 0.0)).rgb;

    // 1. Edge-preserving denoise (fast 5-tap bilateral-lite)
    if (uDenoise > 0.001) {
      float sigma = mix(0.03, 0.12, uDenoise);
      vec3 sum = c;
      float wSum = 1.0;
      float wn = exp(-dot(n - c, n - c) / (2.0 * sigma * sigma));
      float ws = exp(-dot(s - c, s - c) / (2.0 * sigma * sigma));
      float ww = exp(-dot(w - c, w - c) / (2.0 * sigma * sigma));
      float we = exp(-dot(e - c, e - c) / (2.0 * sigma * sigma));
      sum += n * wn + s * ws + w * ww + e * we;
      wSum += wn + ws + ww + we;
      c = mix(c, sum / wSum, uDenoise * 0.85);
    }

    // 2. Debanding + triangular-PDF anti-band dither
    if (uDeband > 0.001) {
      float radius = mix(2.0, 6.0, uDeband);
      vec2 off = tx * radius;
      vec3 d0 = texture(uVideo, uv + vec2(-off.x, -off.y)).rgb;
      vec3 d1 = texture(uVideo, uv + vec2( off.x, -off.y)).rgb;
      vec3 d2 = texture(uVideo, uv + vec2(-off.x,  off.y)).rgb;
      vec3 d3 = texture(uVideo, uv + vec2( off.x,  off.y)).rgb;
      vec3 avg = (d0 + d1 + d2 + d3) * 0.25;
      float diff = max(max(abs(avg.r - c.r), abs(avg.g - c.g)), abs(avg.b - c.b));
      float thresh = mix(0.015, 0.055, uDeband);
      if (diff < thresh) {
        c = mix(c, avg, (1.0 - diff / thresh) * uDeband * 0.72);
      }
      float r1 = hash12(gl_FragCoord.xy + vec2(fract(uTime) * 17.0, 0.0));
      float r2 = hash12(gl_FragCoord.xy + vec2(0.0, fract(uTime) * 31.0));
      c += ((r1 + r2) - 1.0) * (uDeband / 320.0);
    }

    // 3. Anime Ink Line Restore (Osher-Rudin shock filter) & Ink Ridge Darken
    if (uLineThin > 0.001 || uLineDarken > 0.001) {
      vec3 nw = texture(uVideo, uv + vec2(-tx.x, -tx.y)).rgb;
      vec3 ne = texture(uVideo, uv + vec2( tx.x, -tx.y)).rgb;
      vec3 sw = texture(uVideo, uv + vec2(-tx.x,  tx.y)).rgb;
      vec3 se = texture(uVideo, uv + vec2( tx.x,  tx.y)).rgb;

      float lC  = dot(c,  LUMA);
      float lN  = dot(n,  LUMA);
      float lS  = dot(s,  LUMA);
      float lW  = dot(w,  LUMA);
      float lE  = dot(e,  LUMA);
      float lNW = dot(nw, LUMA);
      float lNE = dot(ne, LUMA);
      float lSW = dot(sw, LUMA);
      float lSE = dot(se, LUMA);

      float gx = (lNE + 2.0 * lE + lSE) - (lNW + 2.0 * lW + lSW);
      float gy = (lSW + 2.0 * lS + lSE) - (lNW + 2.0 * lN + lNE);
      float grad = length(vec2(gx, gy));
      float lap = (lN + lS + lE + lW) - 4.0 * lC;

      if (uLineThin > 0.001 && grad > 0.025) {
        vec2 gDir = vec2(gx, gy) / max(grad, 1e-4);
        vec3 cDark = texture(uVideo, uv - gDir * tx * 0.65).rgb;
        vec3 cBright = texture(uVideo, uv + gDir * tx * 0.65).rgb;
        float edgeMask = smoothstep(0.05, 0.28, grad);
        // Concave side (positive Laplacian) -> tighten into dark ink core; convex shoulder -> snap bright
        vec3 target = (lap > 0.0) ? cDark : cBright;
        float strength = clamp(uLineThin * 0.45, 0.0, 0.48) * edgeMask;
        c = mix(c, target, strength);
      }

      if (uLineDarken > 0.001) {
        float localMean = (lN + lS + lE + lW + lNW + lNE + lSW + lSE) * 0.125;
        float darkRidge = max(0.0, localMean - lC);
        float edgeGate = smoothstep(0.06, 0.30, grad);
        float inkMask = clamp(darkRidge * 3.0, 0.0, 1.0) * edgeGate;
        // Restrict ink darkening to true bold outlines so delicate hatching stays organic
        inkMask *= smoothstep(0.72, 0.25, lC);
        c *= 1.0 - inkMask * uLineDarken * 0.36;
      }
    }

    // 4. Contrast-Adaptive Sharpening (delta from original cRaw — avoids amplifying lineDarken/lineThin!)
    if (uSharpen > 0.001) {
      vec3 mn = min(cRaw, min(min(n, s), min(w, e)));
      vec3 mx = max(cRaw, max(max(n, s), max(w, e)));
      vec3 amp = clamp(min(mn, 1.0 - mx) / max(mx, vec3(0.0001)), 0.0, 1.0);
      amp = sqrt(amp);
      vec3 wt = -amp * mix(0.0, 0.16, clamp(uSharpen * 0.65, 0.0, 1.0));
      vec3 sharp = (cRaw + (n + s + w + e) * wt) / (1.0 + 4.0 * wt);
      c += (sharp - cRaw) * clamp(uSharpen * 0.75, 0.0, 1.0);
    }

    return clamp(c, 0.0, 1.0);
  }

  // Hue-preserving highlight rolloff (prevents squashing R while lifting G/B on bright skin!)
  vec3 softRolloff(vec3 c) {
    float mx = max(c.r, max(c.g, c.b));
    if (mx <= 0.82) return clamp(c, 0.0, 1.0);
    float hi = mx - 0.82;
    float newMx = 0.82 + hi / (1.0 + hi * 1.6);
    return clamp(c * (newMx / max(mx, 1e-5)), 0.0, 1.0);
  }

  vec3 computeGodRays(vec2 uv) {
    vec2 sunPos = vec2(uGodRayPos, 1.08);
    vec2 delta = (sunPos - uv) * (0.85 / 12.0);
    float jitter = hash12(gl_FragCoord.xy + vec2(fract(uTime * 0.25) * 19.0, 0.0)) * 0.35;
    vec2 cur = uv + delta * jitter;
    float weight = 1.0;
    float decay = 0.87;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 12; i++) {
      cur += delta;
      if (cur.x >= 0.0 && cur.x <= 1.0 && cur.y >= 0.0 && cur.y <= 1.0) {
        acc += texture(uBloom, cur).rgb * weight;
      }
      weight *= decay;
    }
    float falloff = smoothstep(1.38, 0.12, distance(uv, vec2(uGodRayPos, 0.95)));
    vec3 rayColor = vec3(1.0, 0.95, 0.85);
    return (acc / 12.0) * rayColor * falloff * (uGodRays * 0.58);
  }

  void main() {
    vec2 sampleUv = uUvRect.xy + vUv * uUvRect.zw;
    vec3 rawCol = texture(uRawVideo, sampleUv).rgb;

    // A/B split wipe: left side raw original, right side enhanced/composited
    if (uCompareEnabled == 1) {
      float distPx = abs(vUv.x - uCompareSplit) * uCanvasSize.x;
      if (distPx < 1.25) {
        outColor = vec4(1.0, 0.76, 0.25, 1.0);
        return;
      }
      if (vUv.x < uCompareSplit) {
        outColor = vec4(rawCol, 1.0);
        return;
      }
    }

    // 2.39:1 Cinemascope letterbox bars
    if (uLetterbox > 0.001) {
      float aspect = uCanvasSize.x / max(uCanvasSize.y, 1.0);
      float targetAspect = 2.39;
      if (aspect < targetAspect) {
        float bar = ((1.0 - aspect / targetAspect) * 0.5) * uLetterbox;
        if (vUv.y < bar || vUv.y > 1.0 - bar) {
          outColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }
      }
    }

    vec3 col = sampleAnimeAndDetail(sampleUv);

    // Difference-of-Gaussians Local Depth Clarity (soft-clamped to stop edge halos on ink lines)
    if (abs(uClarity) > 0.001) {
      vec3 baseBlur = texture(uBlurBase, sampleUv).rgb;
      vec3 detail = col - baseBlur;
      detail = detail / (1.0 + abs(detail) * 6.0);
      float l = dot(col, LUMA);
      float midMask = 1.0 - abs(l * 2.0 - 1.0) * 0.6;
      col = clamp(col + detail * (uClarity * 0.88 * midMask), 0.0, 1.0);
    }

    // Linear-light white balance & true photographic EV exposure
    col = pow(max(col, 0.0), vec3(2.2));
    col = applyWhiteBalance(col, uTemperature, uTint);
    col = max(col * exp2(uExposure), 0.0);
    col = pow(max(col, 0.0), vec3(1.0 / 2.2));

    col = applyTone(col);
    col = applySplitTone(col);
    col = applyVibranceSat(col);

    // 3D .cube LUT (trilinear filtered native sampler3D)
    if (uHasLut == 1 && uLutStrength > 0.001) {
      vec3 norm = clamp((col - uLutMin) / max(uLutMax - uLutMin, vec3(1e-4)), 0.0, 1.0);
      vec3 lutUv = norm * ((uLutSize - 1.0) / uLutSize) + (0.5 / uLutSize);
      vec3 lutCol = texture(uLut, lutUv).rgb;
      col = mix(col, lutCol, uLutStrength);
    }

    // Sunlit Light Wrap / Atmospheric Depth Layer (aligned to sampleUv)
    if (uAtmosphere > 0.001) {
      vec3 bgBlur = texture(uBlurBase, sampleUv).rgb;
      float bgLum = dot(bgBlur, LUMA);
      float fgLum = dot(col, LUMA);
      float wrapMask = smoothstep(0.18, 0.88, bgLum) * smoothstep(0.75, 0.12, fgLum);
      vec3 screenWrap = 1.0 - (1.0 - clamp(col, 0.0, 1.0)) * (1.0 - bgBlur * 0.72);
      col = mix(col, screenWrap, clamp(uAtmosphere * 0.52 * wrapMask + uAtmosphere * 0.08, 0.0, 0.65));
    }

    // Volumetric Diagonal Sunlit God-Rays (screen-blended, aligned to sampleUv)
    if (uGodRays > 0.001) {
      vec3 rays = computeGodRays(sampleUv);
      col = 1.0 - (1.0 - clamp(col, 0.0, 1.0)) * (1.0 - clamp(rays, 0.0, 0.65));
    }

    // Bloom & Red-Amber Film Halation (halation gated to specular highlights only — protects skin)
    if (uBloomAmt > 0.001 || uHalation > 0.001) {
      vec3 glow = texture(uBloom, sampleUv).rgb;
      float glowLum = dot(glow, LUMA);
      vec3 bloomCol = glow * (uBloomAmt * 0.28);
      vec3 halationTint = vec3(1.0, 0.28, 0.1);
      float specGate = smoothstep(0.42, 0.92, glowLum);
      vec3 halationCol = glow * halationTint * (uHalation * 0.42 * specGate);
      col += bloomCol + halationCol;
    }

    col = softRolloff(col);

    // Optical Edge Chromatic Fringe (applied AFTER spatial filters so ink/denoise never smear R/B)
    if (uChromaFringe > 0.001) {
      vec3 shifted = sampleWithChroma(sampleUv);
      vec3 rawHere = texture(uVideo, sampleUv).rgb;
      col = clamp(col + (shifted - rawHere) * 0.85, 0.0, 1.0);
    }

    // Procedural Genga / Cel Paper Texture Layer (gives flat digital cels tactile painted depth)
    if (uPaperTexture > 0.001) {
      float pg = paperGrain(gl_FragCoord.xy);
      // Warm-tinted studio animation paper centered around neutral 0.5
      vec3 paper = vec3(pg * 1.02, pg * 1.0, pg * 0.96);
      float l = dot(col, LUMA);
      float texMask = smoothstep(0.03, 0.22, l) * smoothstep(0.99, 0.78, l);
      vec3 blended = blendSoftLight(col, mix(vec3(0.5), clamp(paper, 0.0, 1.0), 0.75));
      col = mix(col, blended, uPaperTexture * 0.68 * (0.4 + 0.6 * texMask));
    }

    // Custom User Texture Layer Injection (PNG/JPG/WebP repeating overlay)
    if (uHasTexture == 1 && uTexOpacity > 0.001) {
      float aspect = uCanvasSize.x / max(uCanvasSize.y, 1.0);
      vec2 texUv = vec2(vUv.x * aspect, vUv.y) * max(uTexScale, 0.1);
      vec3 texCol = texture(uCustomTex, texUv).rgb;
      vec3 comp = applyBlend(col, texCol, uTexBlend);
      col = mix(col, comp, uTexOpacity);
    }

    // Cinematic Vignette
    if (uVignette > 0.001) {
      vec2 p = vUv - 0.5;
      p.x *= min(uCanvasSize.x / max(uCanvasSize.y, 1.0), 1.77);
      float d = length(p);
      float vig = smoothstep(0.95, 0.32, d);
      col *= mix(1.0, vig, uVignette * 0.68);
    }

    // Luminance-weighted animated film grain
    if (uGrain > 0.001) {
      float l = dot(col, LUMA);
      float mask = 1.0 - abs(l * 2.0 - 1.0) * 0.72;
      float seed = floor(uTime * 24.0) * 1.13;
      float n = hash12(gl_FragCoord.xy * 0.85 + vec2(seed * 17.3, seed * 29.7)) - 0.5;
      float n2 = hash12(gl_FragCoord.xy * 0.5 + vec2(seed * 7.1, seed * 11.9)) - 0.5;
      col += (n * 0.7 + n2 * 0.3) * uGrain * 0.085 * mask;
    }

    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }`;

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'Unknown shader compile error';
      gl.deleteShader(sh);
      throw new Error(log);
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Unknown program link error';
      gl.deleteProgram(prog);
      throw new Error(log);
    }
    return prog;
  }

  function getUniforms(gl, prog, names) {
    const map = {};
    for (const n of names) map[n] = gl.getUniformLocation(prog, n);
    return map;
  }

  function buildCssFilter(p) {
    const bright = Math.pow(2, p.exposure * 0.7) * (1 + (p.highlights + p.shadows) * 0.1) * (1 / Math.max(p.gamma, 0.5) * 0.25 + 0.75);
    const cont = Math.max(0.2, 1 + (p.contrast + p.clarity * 0.25) * 0.65);
    const sat = Math.max(0, p.saturation + p.vibrance * 0.45);
    const sepia = Math.max(0, p.temperature * 0.28);
    const hue = p.tint * 14 - Math.min(0, p.temperature) * 18;
    const blur = p.denoise > 0.65 ? (p.denoise - 0.65) * 1.2 : 0;
    const parts = [
      `brightness(${bright.toFixed(3)})`,
      `contrast(${cont.toFixed(3)})`,
      `saturate(${sat.toFixed(3)})`
    ];
    if (sepia > 0.005) parts.push(`sepia(${sepia.toFixed(3)})`);
    if (Math.abs(hue) > 0.2) parts.push(`hue-rotate(${hue.toFixed(1)}deg)`);
    if (blur > 0.05) parts.push(`blur(${blur.toFixed(2)}px)`);
    return parts.join(' ');
  }

  class VideoGradeEngine {
    constructor(video, onTelemetry) {
      this.video = video;
      this.onTelemetry = onTelemetry || (() => {});
      this.canvas = null;
      this.gl = null;
      this.mode = 'idle';
      this.reason = '';
      this.enabled = false;
      this.engineMode = 'auto';
      this.params = { ...globalThis.CINEGRADE_CONFIG.DEFAULT_PARAMS };
      this.activeLutId = '';
      this.lutMeta = null;
      this.lutTex = null;
      this.customTex = null;
      this.customTexDataUrl = '';
      this.hasCustomTexReady = false;
      this.videoTex = null;
      this.fboBloomA = this.fboBloomB = null;
      this.texBloomA = this.texBloomB = null;
      this.fboBaseA = this.fboBaseB = null;
      this.texBaseA = this.texBaseB = null;
      this.fboW = this.fboH = 0;
      this.cnnSupported = false;
      this.maxTexUnits = 16;
      this.highWaterUnit = 0;
      this.cnnPrograms = {}; // { s, m, vl, upscale_m, clamp_stats, clamp_apply }
      this.cnnFbos = {};     // { conv2d_tf: { fbo, tex }, ... }
      this.cnnOutFbo = null;
      this.cnnOutTex = null;
      this.fboStatsH = null; this.texStatsH = null;
      this.fboStatsV = null; this.texStatsV = null;
      this.fboClamped = null; this.texClamped = null;
      this.fboUpscaled = null; this.texUpscaled = null;
      this.upW = 0; this.upH = 0;
      this.cnnW = 0; this.cnnH = 0;
      this.activeCnn = '';
      this.clamped = false;
      this.upscaled = false;
      this.interpolated = false;
      this.outW = 0; this.outH = 0;
      this.prevVideoTex = null;
      this.rawIdx = 0;
      this.hasUploadedOnce = false;
      this.hasPrevRaw = false;
      this.lastDecodedTs = 0;
      this.frameIntervalMs = 41.67;
      this.f1RafId = 0;
      this.pendingF1 = null;
      this.fboDownCurr = null; this.texDownCurr = null;
      this.fboDownPrev = null; this.texDownPrev = null;
      this.fboFlow = null; this.texFlow = null;
      this.fboFlowSmooth = null; this.texFlowSmooth = null;
      this.fboSceneDiff = null; this.texSceneDiff = null;
      this.fboInterp = null; this.texInterp = null;
      this.flowW = 0; this.flowH = 0;
      this.interpW = 0; this.interpH = 0;
      this.vbo = null;
      this.vao = null;
      this.origFilter = '';
      this.origFilterSaved = false;
      this.rafId = 0;
      this.rvfcId = 0;
      this.running = false;
      this.externalDriven = false;
      this.externalMeta = null;
      this.autoOffsets = null;
      this.artSupported = false;
      this.artPrograms = {};
      this.artMrt = null; // { set0, setA, setB, conv6, out, w, h, upW, upH }
      this.activeUpscaler = '';
      this.stabFboA = null; this.stabTexA = null;
      this.stabFboB = null; this.stabTexB = null;
      this.stabIdx = 0; this.stabValid = false;
      this.stabW = 0; this.stabH = 0;
      this.resizeObs = null;
      this.frameTimes = [];
      this.lastRenderMs = 0;
      this.lastTelemetryPush = 0;
      this.startTime = performance.now();
      this.usesStaticParent = false;
      this.onScrollOrResize = () => this.syncGeometry();
      this.onContextLost = (e) => {
        e.preventDefault();
        this.fallbackToCss('WebGL2 context lost');
      };
    }

    initWebGL() {
      const canvas = document.createElement('canvas');
      canvas.className = 'cinegrade-webgl-overlay';
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText = [
        'pointer-events: none',
        'position: absolute',
        'left: 0',
        'top: 0',
        'margin: 0',
        'padding: 0',
        'border: 0',
        'background: transparent',
        'display: block'
      ].join(';');

      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        desynchronized: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false
      });

      if (!gl) throw new Error('WebGL2 unavailable');
      canvas.addEventListener('webglcontextlost', this.onContextLost, false);

      this.cnnSupported = Boolean(
        gl.getExtension('EXT_color_buffer_float') ||
        gl.getExtension('EXT_color_buffer_half_float')
      );
      this.maxTexUnits = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) || 16;
      const maxAtt = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) || 1;
      const maxDrawBuf = gl.getParameter(gl.MAX_DRAW_BUFFERS) || 1;
      this.artSupported = Boolean(this.cnnSupported && maxAtt >= 4 && maxDrawBuf >= 4 && this.maxTexUnits >= 8);

      this.progBright = createProgram(gl, VERT_SRC, BRIGHT_FRAG);
      this.progBlur = createProgram(gl, VERT_SRC, BLUR_FRAG);
      this.progGrade = createProgram(gl, VERT_SRC, GRADE_FRAG);
      this.progStab = createProgram(gl, VERT_SRC, STAB_FRAG);
      this.progDown = createProgram(gl, VERT_SRC, DOWN_FRAG);
      this.progFlow = createProgram(gl, VERT_SRC, FLOW_FRAG);
      this.progFlowSmooth = createProgram(gl, VERT_SRC, FLOW_SMOOTH_FRAG);
      this.progSceneDiff = createProgram(gl, VERT_SRC, SCENE_DIFF_FRAG);
      this.progInterp = createProgram(gl, VERT_SRC, INTERP_FRAG);

      this.uBright = getUniforms(gl, this.progBright, ['uVideo', 'uTexel', 'uThreshold']);
      this.uBlur = getUniforms(gl, this.progBlur, ['uTex', 'uDir']);
      this.uStab = getUniforms(gl, this.progStab, ['uCurr', 'uPrev', 'uStrength']);
      this.uDown = getUniforms(gl, this.progDown, ['uTex', 'uStep']);
      this.uFlow = getUniforms(gl, this.progFlow, ['uCurr', 'uPrev', 'uFlowTexel']);
      this.uFlowSmooth = getUniforms(gl, this.progFlowSmooth, ['uFlow', 'uCurr', 'uFlowTexel']);
      this.uSceneDiff = getUniforms(gl, this.progSceneDiff, ['uCurr', 'uPrev', 'uFlow']);
      this.uInterp = getUniforms(gl, this.progInterp, ['uCurr', 'uPrev', 'uFlow', 'uSceneDiff', 'uFlowTexel', 'uBlendT']);
      this.uGrade = getUniforms(gl, this.progGrade, [
        'uVideo', 'uRawVideo', 'uBloom', 'uBlurBase', 'uCustomTex', 'uLut',
        'uVideoTexel', 'uCanvasSize', 'uUvRect', 'uTime',
        'uExposure', 'uContrast', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks', 'uGamma',
        'uTemperature', 'uTint', 'uSaturation', 'uVibrance',
        'uShadowHue', 'uShadowSat', 'uHighlightHue', 'uHighlightSat', 'uSplitBalance',
        'uSharpen', 'uDenoise', 'uDeband', 'uHalation', 'uBloomAmt', 'uVignette', 'uGrain', 'uLetterbox',
        'uLineDarken', 'uLineThin', 'uClarity', 'uAtmosphere', 'uPaperTexture', 'uChromaFringe',
        'uGodRays', 'uGodRayPos',
        'uHasTexture', 'uTexOpacity', 'uTexBlend', 'uTexScale',
        'uHasLut', 'uLutSize', 'uLutStrength', 'uLutMin', 'uLutMax',
        'uCompareEnabled', 'uCompareSplit'
      ]);

      const verts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      this.vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(this.progGrade, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      // Source video ping-pong textures (videoTex = slot 0, prevVideoTex = slot 1)
      this.videoTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.prevVideoTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.prevVideoTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      // Placeholder custom texture layer (REPEAT wrapping for seamless tiling)
      this.customTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.customTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(
        gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([128, 128, 128, 255])
      );

      // Placeholder 1x1x1 3D LUT texture
      this.lutTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage3D(
        gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([0, 0, 0, 255])
      );

      this.canvas = canvas;
      this.gl = gl;
    }

    ensureFbos(w, h) {
      const gl = this.gl;
      const bw = Math.max(64, Math.round(w * 0.25));
      const bh = Math.max(36, Math.round(h * 0.25));
      if (this.fboBloomA && bw === this.fboW && bh === this.fboH) return;

      this.destroyFbos();
      const makeFbo = () => {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        return { fbo, tex };
      };
      const ba = makeFbo();
      const bb = makeFbo();
      const ca = makeFbo();
      const cb = makeFbo();
      this.fboBloomA = ba.fbo; this.texBloomA = ba.tex;
      this.fboBloomB = bb.fbo; this.texBloomB = bb.tex;
      this.fboBaseA = ca.fbo;  this.texBaseA = ca.tex;
      this.fboBaseB = cb.fbo;  this.texBaseB = cb.tex;
      this.fboW = bw; this.fboH = bh;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    destroyFbos() {
      const gl = this.gl;
      if (!gl) return;
      for (const fb of [this.fboBloomA, this.fboBloomB, this.fboBaseA, this.fboBaseB]) {
        if (fb) gl.deleteFramebuffer(fb);
      }
      for (const tx of [this.texBloomA, this.texBloomB, this.texBaseA, this.texBaseB]) {
        if (tx) gl.deleteTexture(tx);
      }
      this.fboBloomA = this.fboBloomB = this.fboBaseA = this.fboBaseB = null;
      this.texBloomA = this.texBloomB = this.texBaseA = this.texBaseB = null;
      this.fboW = this.fboH = 0;
    }

    uploadLut(lutEntry) {
      if (!this.gl || !this.lutTex) {
        this.lutMeta = lutEntry || null;
        return;
      }
      if (!lutEntry) {
        this.activeLutId = '';
        this.lutMeta = null;
        return;
      }
      if (this.activeLutId === lutEntry.id && this.lutMeta) return;

      const gl = this.gl;
      const rgba = globalThis.CINEGRADE_LUT.decodeLutToRGBA(lutEntry);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(
        gl.TEXTURE_3D, 0, gl.RGBA8,
        lutEntry.size, lutEntry.size, lutEntry.size,
        0, gl.RGBA, gl.UNSIGNED_BYTE, rgba
      );
      this.activeLutId = lutEntry.id;
      this.lutMeta = lutEntry;
    }

    uploadCustomTexture(dataUrl) {
      if (!dataUrl) {
        this.customTexDataUrl = '';
        this.hasCustomTexReady = false;
        return;
      }
      if (this.customTexDataUrl === dataUrl) return;
      this.customTexDataUrl = dataUrl;
      this.hasCustomTexReady = false;

      const img = new Image();
      img.onload = () => {
        if (!this.gl || !this.customTex || this.customTexDataUrl !== dataUrl) return;
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this.customTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        this.hasCustomTexReady = true;
        if (this.enabled && this.mode === 'webgl2') this.renderFrame();
      };
      img.src = dataUrl;
    }

    mountCanvas() {
      if (!this.canvas || !this.video.parentElement) return;
      const parent = this.video.parentElement;
      const isStatic = getComputedStyle(parent).position === 'static';
      this.usesStaticParent = isStatic;

      if (isStatic) {
        this.canvas.style.position = 'fixed';
        if (this.canvas.parentElement !== document.documentElement) {
          document.documentElement.appendChild(this.canvas);
        }
      } else {
        this.canvas.style.position = 'absolute';
        const vZ = getComputedStyle(this.video).zIndex;
        this.canvas.style.zIndex = vZ === 'auto' ? 'auto' : vZ;
        if (this.video.nextSibling !== this.canvas) {
          parent.insertBefore(this.canvas, this.video.nextSibling);
        }
      }
      this.syncGeometry();
    }

    computeVideoDrawRect() {
      const rect = this.video.getBoundingClientRect();
      const vw = this.video.videoWidth || rect.width || 1;
      const vh = this.video.videoHeight || rect.height || 1;
      const ew = rect.width || 1;
      const eh = rect.height || 1;
      const fit = getComputedStyle(this.video).objectFit || 'contain';

      let drawX = 0, drawY = 0, drawW = ew, drawH = eh;
      let uvX = 0, uvY = 0, uvW = 1, uvH = 1;
      const vAspect = vw / vh;
      const eAspect = ew / eh;

      if (fit === 'contain' || fit === 'scale-down') {
        if (fit === 'scale-down' && vw <= ew && vh <= eh) {
          drawW = vw; drawH = vh;
          drawX = (ew - vw) * 0.5; drawY = (eh - vh) * 0.5;
        } else if (vAspect > eAspect) {
          drawW = ew; drawH = ew / vAspect;
          drawY = (eh - drawH) * 0.5;
        } else {
          drawH = eh; drawW = eh * vAspect;
          drawX = (ew - drawW) * 0.5;
        }
      } else if (fit === 'cover') {
        if (vAspect > eAspect) {
          uvW = eAspect / vAspect; uvX = (1 - uvW) * 0.5;
        } else {
          uvH = vAspect / eAspect; uvY = (1 - uvH) * 0.5;
        }
      }
      return { rect, drawX, drawY, drawW, drawH, uvX, uvY, uvW, uvH };
    }

    syncGeometry() {
      if (!this.canvas) return;
      const g = this.computeVideoDrawRect();
      if (g.rect.width < 10 || g.rect.height < 10) {
        this.canvas.style.display = 'none';
        return;
      }
      this.canvas.style.display = 'block';

      if (this.usesStaticParent) {
        this.canvas.style.left = `${g.rect.left + g.drawX}px`;
        this.canvas.style.top = `${g.rect.top + g.drawY}px`;
      } else {
        const parentRect = this.video.parentElement?.getBoundingClientRect() || g.rect;
        this.canvas.style.left = `${(g.rect.left - parentRect.left) + g.drawX}px`;
        this.canvas.style.top = `${(g.rect.top - parentRect.top) + g.drawY}px`;
      }

      this.canvas.style.width = `${g.drawW}px`;
      this.canvas.style.height = `${g.drawH}px`;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(2, Math.round(g.drawW * dpr));
      const targetH = Math.max(2, Math.round(g.drawH * dpr));
      if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
        this.canvas.width = targetW;
        this.canvas.height = targetH;
      }
      this.uvRect = [g.uvX, g.uvY, g.uvW, g.uvH];
    }

    checkDrm() {
      try { return Boolean(this.video.mediaKeys); } catch { return false; }
    }

    saveOrigFilter() {
      if (!this.origFilterSaved) {
        this.origFilter = this.video.style.filter || '';
        this.origFilterSaved = true;
      }
    }

    restoreOrigFilter() {
      if (this.origFilterSaved) {
        this.video.style.filter = this.origFilter;
        this.origFilterSaved = false;
      }
    }

    fallbackToCss(reason) {
      this.stopLoop();
      this.unmountCanvas();
      this.mode = 'css';
      this.reason = reason || 'CORS protected stream';
      if (this.enabled) {
        this.saveOrigFilter();
        this.video.style.filter = buildCssFilter(this.params);
      }
      this.emitTelemetry(true);
    }

    apply(enabled, params, engineMode, lutEntry, textureDataUrl) {
      this.enabled = Boolean(enabled);
      this.params = { ...globalThis.CINEGRADE_CONFIG.DEFAULT_PARAMS, ...params };
      this.engineMode = engineMode || 'auto';

      if (!this.enabled) {
        this.stop();
        this.mode = 'idle';
        this.reason = 'Bypassed';
        this.emitTelemetry(true);
        return;
      }

      if (this.checkDrm()) {
        this.stop();
        this.mode = 'drm';
        this.reason = 'Hardware DRM blocks pixel shaders';
        this.emitTelemetry(true);
        return;
      }

      if (this.engineMode === 'css') {
        this.fallbackToCss('CSS mode selected');
        return;
      }

      if (this.mode === 'css' && this.reason.includes('CORS') && this.engineMode === 'auto') {
        this.saveOrigFilter();
        this.video.style.filter = buildCssFilter(this.params);
        this.emitTelemetry(true);
        return;
      }

      try {
        if (!this.gl) this.initWebGL();
        this.restoreOrigFilter();
        if (lutEntry) this.uploadLut(lutEntry);
        else this.lutMeta = null;
        this.uploadCustomTexture(this.params.textureEnabled ? (textureDataUrl || '') : '');

        this.mountCanvas();
        this.mode = 'webgl2';
        this.reason = '';

        if (!this.resizeObs) {
          this.resizeObs = new ResizeObserver(() => {
            this.syncGeometry();
            if (this.mode === 'webgl2') this.renderFrame();
          });
          this.resizeObs.observe(this.video);
        }
        window.addEventListener('resize', this.onScrollOrResize, { passive: true });
        window.addEventListener('scroll', this.onScrollOrResize, { passive: true });

        if (!this.video.paused && !this.video.ended) {
          if (this.externalDriven) {
            this.stopLoop();
          } else if (!this.running) {
            this.running = true;
            this.scheduleNext();
          } else {
            this.renderFrame();
          }
        } else {
          this.renderFrame();
        }
      } catch (err) {
        this.fallbackToCss(err?.message || 'WebGL2 unavailable');
      }
    }

    activeRawTex() {
      return this.rawIdx === 0 ? this.videoTex : this.prevVideoTex;
    }

    previousRawTex() {
      return this.rawIdx === 0 ? this.prevVideoTex : this.videoTex;
    }

    cancelPendingF1() {
      if (this.f1RafId) {
        cancelAnimationFrame(this.f1RafId);
        this.f1RafId = 0;
      }
      this.pendingF1 = null;
    }

    schedulePendingF1(currTex, vw, vh, dueTs) {
      this.cancelPendingF1();
      this.pendingF1 = { tex: currTex, vw, vh, dueTs };
      const tick = () => {
        this.f1RafId = 0;
        const job = this.pendingF1;
        if (!job || !this.running || this.mode !== 'webgl2' || !this.enabled || this.video.paused || this.video.ended) {
          this.pendingF1 = null;
          return;
        }
        const now = performance.now();
        if (now + 3.5 < job.dueTs) {
          this.f1RafId = requestAnimationFrame(tick);
          return;
        }
        this.pendingF1 = null;
        this.drawCompositePass(job.tex, job.tex, this.canvas.width, this.canvas.height, job.vw, job.vh, now);
      };
      this.f1RafId = requestAnimationFrame(tick);
    }

    resetTemporal() {
      this.cancelPendingF1();
      this.hasPrevRaw = false;
      this.stabValid = false;
      this.interpolated = false;
    }

    destroyFlowFbos() {
      const gl = this.gl;
      if (!gl) return;
      for (const [fk, tk] of [
        ['fboDownCurr', 'texDownCurr'],
        ['fboDownPrev', 'texDownPrev'],
        ['fboFlow', 'texFlow'],
        ['fboFlowSmooth', 'texFlowSmooth'],
        ['fboSceneDiff', 'texSceneDiff'],
        ['fboInterp', 'texInterp']
      ]) {
        if (this[fk]) gl.deleteFramebuffer(this[fk]);
        if (this[tk]) gl.deleteTexture(this[tk]);
        this[fk] = null;
        this[tk] = null;
      }
      this.flowW = this.flowH = this.interpW = this.interpH = 0;
    }

    ensureFlowFbos(vw, vh) {
      // Normalized ~320px pyramid width -> identical motion range at 720p, 1080p, 1440p & 4K!
      const fw = 320;
      const fh = Math.max(120, Math.round(fw * (vh / Math.max(vw, 1))));
      if (this.fboFlow && this.fboDownCurr && this.fboSceneDiff && this.fboInterp && fw === this.flowW && fh === this.flowH && vw === this.interpW && vh === this.interpH) {
        return true;
      }
      this.destroyFlowFbos();
      const gl = this.gl;
      const dc = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, fw, fh);
      const dp = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, fw, fh);
      const f1 = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, fw, fh);
      const f2 = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, fw, fh);
      const sd = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, 1, 1);
      const fi = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, vw, vh);
      if (!dc || !dp || !f1 || !f2 || !sd || !fi) {
        for (const pair of [dc, dp, f1, f2, sd, fi]) {
          if (pair) { gl.deleteFramebuffer(pair.fbo); gl.deleteTexture(pair.tex); }
        }
        return false;
      }
      this.fboDownCurr = dc.fbo; this.texDownCurr = dc.tex;
      this.fboDownPrev = dp.fbo; this.texDownPrev = dp.tex;
      this.fboFlow = f1.fbo; this.texFlow = f1.tex;
      this.fboFlowSmooth = f2.fbo; this.texFlowSmooth = f2.tex;
      this.fboSceneDiff = sd.fbo; this.texSceneDiff = sd.tex;
      this.fboInterp = fi.fbo; this.texInterp = fi.tex;
      this.flowW = fw; this.flowH = fh;
      this.interpW = vw; this.interpH = vh;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return true;
    }

    runOpticalFlowMidpoint(prevTex, currTex, vw, vh) {
      if (!this.cnnSupported || !this.ensureFlowFbos(vw, vh)) return null;
      const gl = this.gl;
      const stepX = (1 / this.flowW) * 0.33;
      const stepY = (1 / this.flowH) * 0.33;

      // Pass 1-2: Anti-aliased 3x3 box downsample to ~320px pyramid (curr & prev)
      this.unbindExtraUnits(1);
      gl.viewport(0, 0, this.flowW, this.flowH);
      gl.useProgram(this.progDown);
      gl.uniform2f(this.uDown.uStep, stepX, stepY);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboDownCurr);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, currTex); gl.uniform1i(this.uDown.uTex, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboDownPrev);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, prevTex); gl.uniform1i(this.uDown.uTex, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 3: Block-matching optical flow on anti-aliased pyramid
      this.unbindExtraUnits(2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboFlow);
      gl.viewport(0, 0, this.flowW, this.flowH);
      gl.useProgram(this.progFlow);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texDownCurr); gl.uniform1i(this.uFlow.uCurr, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texDownPrev); gl.uniform1i(this.uFlow.uPrev, 1);
      gl.uniform2f(this.uFlow.uFlowTexel, 1 / this.flowW, 1 / this.flowH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 4: Edge + confidence weighted bilateral flow smoothing
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboFlowSmooth);
      gl.viewport(0, 0, this.flowW, this.flowH);
      gl.useProgram(this.progFlowSmooth);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texFlow); gl.uniform1i(this.uFlowSmooth.uFlow, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texDownCurr); gl.uniform1i(this.uFlowSmooth.uCurr, 1);
      gl.uniform2f(this.uFlowSmooth.uFlowTexel, 1 / this.flowW, 1 / this.flowH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 5: Whole-frame 1x1 scene-cut & global chaos detector (zero CPU readback!)
      this.unbindExtraUnits(3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboSceneDiff);
      gl.viewport(0, 0, 1, 1);
      gl.useProgram(this.progSceneDiff);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texDownCurr); gl.uniform1i(this.uSceneDiff.uCurr, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texDownPrev); gl.uniform1i(this.uSceneDiff.uPrev, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texFlowSmooth); gl.uniform1i(this.uSceneDiff.uFlow, 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Pass 6: Cut-safe & divergence-safe bidirectional midpoint warp (full native res)
      this.unbindExtraUnits(4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboInterp);
      gl.viewport(0, 0, this.interpW, this.interpH);
      gl.useProgram(this.progInterp);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, currTex); gl.uniform1i(this.uInterp.uCurr, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, prevTex); gl.uniform1i(this.uInterp.uPrev, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.texFlowSmooth); gl.uniform1i(this.uInterp.uFlow, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.texSceneDiff); gl.uniform1i(this.uInterp.uSceneDiff, 3);
      gl.uniform2f(this.uInterp.uFlowTexel, 1 / this.flowW, 1 / this.flowH);
      gl.uniform1f(this.uInterp.uBlendT, 0.5);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.highWaterUnit = Math.max(this.highWaterUnit, 4);

      return this.texInterp;
    }

    scheduleNext() {
      if (!this.running || this.mode !== 'webgl2') return;
      if (this.video.paused || this.video.ended) {
        this.running = false;
        return;
      }
      if (typeof this.video.requestVideoFrameCallback === 'function') {
        this.rvfcId = this.video.requestVideoFrameCallback(() => {
          this.renderFrame(true);
          this.scheduleNext();
        });
      } else {
        this.rafId = requestAnimationFrame(() => {
          if (this.running && this.mode === 'webgl2') this.renderFrame(true);
          this.scheduleNext();
        });
      }
    }

    destroyCnnFbos() {
      const gl = this.gl;
      if (!gl) return;
      for (const entry of Object.values(this.cnnFbos)) {
        if (entry.fbo) gl.deleteFramebuffer(entry.fbo);
        if (entry.tex) gl.deleteTexture(entry.tex);
      }
      this.cnnFbos = {};
      for (const [fk, tk] of [
        ['cnnOutFbo', 'cnnOutTex'],
        ['fboStatsH', 'texStatsH'],
        ['fboStatsV', 'texStatsV'],
        ['fboClamped', 'texClamped'],
        ['fboUpscaled', 'texUpscaled']
      ]) {
        if (this[fk]) gl.deleteFramebuffer(this[fk]);
        if (this[tk]) gl.deleteTexture(this[tk]);
        this[fk] = null;
        this[tk] = null;
      }
      this.cnnW = this.cnnH = this.upW = this.upH = 0;
    }

    ensureCnnPrograms(modelKey) {
      if (this.cnnPrograms[modelKey]) return this.cnnPrograms[modelKey];
      const defs = globalThis.CINEGRADE_ANIME4K?.MODELS?.[modelKey];
      if (!defs || !defs.length) return null;

      // Verify device texture unit limit before compiling heavy multi-bind passes (e.g. CNN-VL = 15 binds)
      const maxNeeded = Math.max(...defs.map((d) => d.binds.length));
      if (maxNeeded > this.maxTexUnits) {
        return null;
      }

      const gl = this.gl;
      const compiled = [];
      for (const d of defs) {
        const prog = createProgram(gl, VERT_SRC, d.fragment);
        const bindLocs = {};
        for (const b of d.binds) bindLocs[b] = gl.getUniformLocation(prog, `u_${b}`);
        compiled.push({
          name: d.name,
          binds: d.binds,
          save: d.save,
          isFinal: Boolean(d.isFinal),
          isX2: Boolean(d.isX2),
          prog,
          uTexel: gl.getUniformLocation(prog, 'uTexel'),
          uInputSize: gl.getUniformLocation(prog, 'uInputSize'),
          uStrength: (d.isFinal && (modelKey === 's' || modelKey === 'm' || modelKey === 'vl' || modelKey === 'gan_uul'))
            ? gl.getUniformLocation(prog, 'uStrength')
            : null,
          bindLocs
        });
      }
      this.cnnPrograms[modelKey] = compiled;
      return compiled;
    }

    makeTexFbo(internalFormat, type, w, h) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, gl.RGBA, type, null);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(fbo);
        gl.deleteTexture(tex);
        return null;
      }
      return { fbo, tex };
    }

    ensureCnnFbos(modelKeys, vw, vh) {
      const maxEdge = 1920;
      let tw = vw;
      let th = vh;
      if (Math.max(tw, th) > maxEdge) {
        const scale = maxEdge / Math.max(tw, th);
        tw = Math.max(2, Math.round(tw * scale));
        th = Math.max(2, Math.round(th * scale));
      }

      const gl = this.gl;
      if (tw !== this.cnnW || th !== this.cnnH) {
        this.destroyCnnFbos();
      }

      // Collect needed intermediate float feature-map names across active models
      const neededSaves = new Set();
      let needClamp = false;
      let needUpscale = false;
      for (const mk of modelKeys) {
        if (mk === 'clamp_stats' || mk === 'clamp_apply') { needClamp = true; continue; }
        if (mk === 'upscale_m' || mk === 'upscale_gan_m') needUpscale = true;
        const defs = globalThis.CINEGRADE_ANIME4K?.MODELS?.[mk] || [];
        for (const d of defs) {
          if (!d.isFinal && d.save !== 'STATSMAX') neededSaves.add(d.save);
        }
      }

      for (const s of neededSaves) {
        if (this.cnnFbos[s]) continue;
        const pair = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, tw, th);
        if (!pair) {
          this.cnnSupported = false;
          this.destroyCnnFbos();
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          return false;
        }
        this.cnnFbos[s] = pair;
      }

      if (!this.cnnOutFbo) {
        const outPair = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, tw, th);
        if (!outPair) {
          this.cnnSupported = false;
          this.destroyCnnFbos();
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          return false;
        }
        this.cnnOutFbo = outPair.fbo;
        this.cnnOutTex = outPair.tex;
      }

      if (needClamp) {
        if (!this.fboStatsH) {
          const h = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, tw, th);
          if (!h) { this.cnnSupported = false; this.destroyCnnFbos(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return false; }
          this.fboStatsH = h.fbo; this.texStatsH = h.tex;
        }
        if (!this.fboStatsV) {
          const v = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, tw, th);
          if (!v) { this.cnnSupported = false; this.destroyCnnFbos(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return false; }
          this.fboStatsV = v.fbo; this.texStatsV = v.tex;
        }
        if (!this.fboClamped) {
          const c = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, tw, th);
          if (!c) { this.cnnSupported = false; this.destroyCnnFbos(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return false; }
          this.fboClamped = c.fbo; this.texClamped = c.tex;
        }
      }

      if (needUpscale) {
        const uw = tw * 2;
        const uh = th * 2;
        if (!this.fboUpscaled || this.upW !== uw || this.upH !== uh) {
          if (this.fboUpscaled) gl.deleteFramebuffer(this.fboUpscaled);
          if (this.texUpscaled) gl.deleteTexture(this.texUpscaled);
          const up = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, uw, uh);
          if (!up) { this.cnnSupported = false; this.destroyCnnFbos(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return false; }
          this.fboUpscaled = up.fbo; this.texUpscaled = up.tex;
          this.upW = uw; this.upH = uh;
        }
      }

      this.cnnW = tw;
      this.cnnH = th;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return true;
    }

    unbindExtraUnits(fromUnit) {
      const gl = this.gl;
      for (let i = fromUnit; i < this.highWaterUnit; i++) {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      this.highWaterUnit = Math.max(this.highWaterUnit, fromUnit);
    }

    runPass(p, targetFbo, targetW, targetH, inputW, inputH, bindResolver, strength) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(p.prog);
      if (p.uTexel) gl.uniform2f(p.uTexel, 1 / inputW, 1 / inputH);
      if (p.uInputSize) gl.uniform2f(p.uInputSize, inputW, inputH);
      if (p.uStrength !== null && strength !== undefined) gl.uniform1f(p.uStrength, strength);
      for (let i = 0; i < p.binds.length; i++) {
        const bName = p.binds[i];
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, bindResolver(bName));
        gl.uniform1i(p.bindLocs[bName], i);
      }
      this.unbindExtraUnits(p.binds.length);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    destroyArtFbos() {
      const gl = this.gl;
      if (!gl || !this.artMrt) return;
      const m = this.artMrt;
      for (const s of [m.set0, m.setA, m.setB]) {
        if (!s) continue;
        if (s.fbo) gl.deleteFramebuffer(s.fbo);
        for (const t of (s.texs || [])) if (t) gl.deleteTexture(t);
      }
      if (m.conv6) { gl.deleteFramebuffer(m.conv6.fbo); gl.deleteTexture(m.conv6.tex); }
      if (m.out) { gl.deleteFramebuffer(m.out.fbo); gl.deleteTexture(m.out.tex); }
      this.artMrt = null;
    }

    ensureArtPrograms(modelKey) {
      if (this.artPrograms[modelKey]) return this.artPrograms[modelKey];
      const defs = globalThis.CINEGRADE_ARTCNN?.MODELS?.[modelKey];
      if (!defs || defs.length !== 8) return null;
      const gl = this.gl;
      const compiled = [];
      const ch = globalThis.CINEGRADE_ARTCNN?.channels || 4;
      for (const d of defs) {
        const prog = createProgram(gl, VERT_SRC, d.fragment);
        const locs = {
          prog, kind: d.kind, outputs: d.outputs, isX2: Boolean(d.isX2),
          uSize: gl.getUniformLocation(prog, 'uSize'),
          uMain: gl.getUniformLocation(prog, 'uMain'),
          uConv6: gl.getUniformLocation(prog, 'uConv6'),
          uIn: [], uA: [], uB: []
        };
        if (d.kind === 'mid') {
          for (let i = 0; i < ch; i++) locs.uIn.push(gl.getUniformLocation(prog, `uIn${i}`));
        } else if (d.kind === 'conv6') {
          for (let i = 0; i < ch; i++) {
            locs.uA.push(gl.getUniformLocation(prog, `uA${i}`));
            locs.uB.push(gl.getUniformLocation(prog, `uB${i}`));
          }
        }
        compiled.push(locs);
      }
      this.artPrograms[modelKey] = compiled;
      return compiled;
    }

    makeMrtSet(w, h, count = 4) {
      const gl = this.gl;
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      const texs = [];
      const bufs = [];
      for (let i = 0; i < count; i++) {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
        texs.push(tex);
        bufs.push(gl.COLOR_ATTACHMENT0 + i);
      }
      gl.drawBuffers(bufs);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (!ok) {
        gl.deleteFramebuffer(fbo);
        for (const t of texs) gl.deleteTexture(t);
        return null;
      }
      return { fbo, texs, bufs };
    }

    ensureArtFbos(w, h) {
      if (this.artMrt && this.artMrt.w === w && this.artMrt.h === h) return true;
      this.destroyArtFbos();
      const gl = this.gl;
      const ch = globalThis.CINEGRADE_ARTCNN?.channels || 4;
      const set0 = this.makeMrtSet(w, h, ch);
      const setA = this.makeMrtSet(w, h, ch);
      const setB = this.makeMrtSet(w, h, ch);
      const conv6 = this.makeTexFbo(gl.RGBA16F, gl.HALF_FLOAT, w, h);
      const out = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, w * 2, h * 2);
      if (!set0 || !setA || !setB || !conv6 || !out) {
        this.artMrt = { set0, setA, setB, conv6, out, w: 0, h: 0 };
        this.destroyArtFbos();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return false;
      }
      this.artMrt = { set0, setA, setB, conv6, out, w, h, upW: w * 2, upH: h * 2 };
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return true;
    }

    runArtCnnUpscale(inputTex, modelKey, w, h) {
      if (!this.artSupported || !globalThis.CINEGRADE_ARTCNN) return null;
      const progs = this.ensureArtPrograms(modelKey);
      if (!progs || !this.ensureArtFbos(w, h)) return null;
      const gl = this.gl;
      const m = this.artMrt;

      const ch = globalThis.CINEGRADE_ARTCNN?.channels || 4;
      // Pass 0: RGB -> LUMA -> conv2d (set0, MRT targets)
      this.unbindExtraUnits(1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.set0.fbo);
      gl.drawBuffers(m.set0.bufs);
      gl.viewport(0, 0, w, h);
      gl.useProgram(progs[0].prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, inputTex);
      gl.uniform1i(progs[0].uMain, 0);
      gl.uniform2f(progs[0].uSize, w, h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Passes 1..5: Conv2D-1..5 (ping-pong setA <-> setB)
      let srcSet = m.set0;
      let dstSet = m.setA;
      for (let idx = 1; idx <= 5; idx++) {
        const p = progs[idx];
        this.unbindExtraUnits(ch);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstSet.fbo);
        gl.drawBuffers(dstSet.bufs);
        gl.viewport(0, 0, w, h);
        gl.useProgram(p.prog);
        for (let i = 0; i < ch; i++) {
          gl.activeTexture(gl.TEXTURE0 + i);
          gl.bindTexture(gl.TEXTURE_2D, srcSet.texs[i]);
          gl.uniform1i(p.uIn[i], i);
        }
        gl.uniform2f(p.uSize, w, h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        srcSet = dstSet;
        dstSet = (dstSet === m.setA) ? m.setB : m.setA;
      }

      // Pass 6: Conv2D-6 (skip add set0 + srcSet -> 1 RGBA16F texture)
      const p6 = progs[6];
      this.unbindExtraUnits(ch * 2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.conv6.fbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.viewport(0, 0, w, h);
      gl.useProgram(p6.prog);
      for (let i = 0; i < ch; i++) {
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, m.set0.texs[i]);
        gl.uniform1i(p6.uA[i], i);
        gl.activeTexture(gl.TEXTURE0 + ch + i);
        gl.bindTexture(gl.TEXTURE_2D, srcSet.texs[i]);
        gl.uniform1i(p6.uB[i], ch + i);
      }
      gl.uniform2f(p6.uSize, w, h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.highWaterUnit = Math.max(this.highWaterUnit, ch * 2);

      // Pass 7: Depth-to-Space + exact BT.709 YCbCr chroma preserve -> 2x RGB
      const p7 = progs[7];
      this.unbindExtraUnits(2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.out.fbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.viewport(0, 0, m.upW, m.upH);
      gl.useProgram(p7.prog);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, inputTex); gl.uniform1i(p7.uMain, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, m.conv6.tex); gl.uniform1i(p7.uConv6, 1);
      gl.uniform2f(p7.uSize, w, h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      return { tex: m.out.tex, w: m.upW, h: m.upH };
    }

    destroyStabFbos() {
      const gl = this.gl;
      if (!gl) return;
      for (const f of [this.stabFboA, this.stabFboB]) if (f) gl.deleteFramebuffer(f);
      for (const t of [this.stabTexA, this.stabTexB]) if (t) gl.deleteTexture(t);
      this.stabFboA = this.stabFboB = null;
      this.stabTexA = this.stabTexB = null;
      this.stabW = this.stabH = 0;
      this.stabValid = false;
    }

    runAntiShimmer(inputTex, w, h, strength) {
      const gl = this.gl;
      if (!this.stabFboA || this.stabW !== w || this.stabH !== h) {
        this.destroyStabFbos();
        const a = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, w, h);
        const b = this.makeTexFbo(gl.RGBA8, gl.UNSIGNED_BYTE, w, h);
        if (!a || !b) {
          if (a) { gl.deleteFramebuffer(a.fbo); gl.deleteTexture(a.tex); }
          if (b) { gl.deleteFramebuffer(b.fbo); gl.deleteTexture(b.tex); }
          return inputTex;
        }
        this.stabFboA = a.fbo; this.stabTexA = a.tex;
        this.stabFboB = b.fbo; this.stabTexB = b.tex;
        this.stabW = w; this.stabH = h;
      }
      const dstFbo = this.stabIdx === 0 ? this.stabFboA : this.stabFboB;
      const dstTex = this.stabIdx === 0 ? this.stabTexA : this.stabTexB;
      const prevTex = this.stabIdx === 0 ? this.stabTexB : this.stabTexA;

      this.unbindExtraUnits(2);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(this.progStab);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, inputTex); gl.uniform1i(this.uStab.uCurr, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.stabValid ? prevTex : inputTex); gl.uniform1i(this.uStab.uPrev, 1);
      gl.uniform1f(this.uStab.uStrength, this.stabValid ? strength : 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      this.stabIdx ^= 1;
      this.stabValid = true;
      return dstTex;
    }

    runAnime4KPipeline(inputTex, restoreKey, strength, doClamp, doUpscale, upscalerMode, vw, vh) {
      const out = { tex: inputTex, w: vw, h: vh, cnn: '', clamped: false, upscaled: false, upscaler: '' };
      if (!this.cnnSupported || !globalThis.CINEGRADE_ANIME4K) return out;

      // Only allow exact 2x neural upscale when input <= 1440px max edge (exact 2x grid up to 2880px!)
      const allowUpscale = Boolean(doUpscale && Math.max(vw, vh) <= 1440);
      const wantArt = allowUpscale && (upscalerMode === 1 || upscalerMode === 2) && this.artSupported && Boolean(globalThis.CINEGRADE_ARTCNN);
      const upscaleKey = restoreKey === 'gan_uul' ? 'upscale_gan_m' : 'upscale_m';
      const wantClamp = Boolean(doClamp && restoreKey);
      const keys = [];
      if (restoreKey) keys.push(restoreKey);
      if (wantClamp) { keys.push('clamp_stats', 'clamp_apply'); }
      if (allowUpscale && !wantArt) keys.push(upscaleKey);
      if (keys.length === 0 && !wantArt) return out;

      // Ensure programs compile cleanly (graceful fallback if VL exceeds device MAX_TEXTURE_IMAGE_UNITS)
      let activeKey = restoreKey;
      if (activeKey && !this.ensureCnnPrograms(activeKey)) {
        if (activeKey === 'vl' && this.ensureCnnPrograms('m')) {
          activeKey = 'm';
          keys[0] = 'm';
        } else {
          return out;
        }
      }
      for (const k of keys) {
        if (!this.ensureCnnPrograms(k)) return out;
      }
      if (keys.length > 0 && !this.ensureCnnFbos(keys, vw, vh)) return out;

      let curTex = inputTex;

      // Step 1 (Mode A pre-stats): compute 5x5 local max luma from input frame
      if (wantClamp) {
        const stats = this.cnnPrograms['clamp_stats'];
        this.runPass(stats[0], this.fboStatsH, this.cnnW, this.cnnH, this.cnnW, this.cnnH, () => inputTex);
        this.runPass(stats[1], this.fboStatsV, this.cnnW, this.cnnH, this.cnnW, this.cnnH,
          (b) => (b === 'STATSMAX' ? this.texStatsH : inputTex));
      }

      // Step 2 (Mode A restore): run Anime4K Restore CNN/GAN (S, M, VL, or GAN-UUL)
      if (activeKey) {
        const progs = this.cnnPrograms[activeKey];
        for (const p of progs) {
          const targetFbo = p.isFinal ? this.cnnOutFbo : this.cnnFbos[p.save].fbo;
          this.runPass(
            p, targetFbo, this.cnnW, this.cnnH, this.cnnW, this.cnnH,
            (b) => (b === 'MAIN' ? inputTex : this.cnnFbos[b].tex),
            strength
          );
        }
        curTex = this.cnnOutTex;
        out.tex = curTex;
        out.w = this.cnnW;
        out.h = this.cnnH;
        out.cnn = activeKey;
      }

      // Step 3 (Mode A de-ring): clamp highlight overshoot back to original raw 5x5 STATSMAX
      if (wantClamp) {
        const applyP = this.cnnPrograms['clamp_apply'][0];
        this.runPass(
          applyP, this.fboClamped, this.cnnW, this.cnnH, this.cnnW, this.cnnH,
          (b) => (b === 'STATSMAX' ? this.texStatsV : curTex)
        );
        curTex = this.texClamped;
        out.tex = curTex;
        out.clamped = true;
      }

      // Step 4 (super-resolution): ArtCNN C4F16 / DN (8 passes, 4 MRT) OR Anime4K x2 (9p / 23p)
      if (wantArt) {
        const artKey = upscalerMode === 2 ? 'c4f16_dn' : 'c4f16';
        const artW = activeKey ? this.cnnW : vw;
        const artH = activeKey ? this.cnnH : vh;
        const res = this.runArtCnnUpscale(curTex, artKey, artW, artH);
        if (res) {
          out.tex = res.tex;
          out.w = res.w;
          out.h = res.h;
          out.upscaled = true;
          out.upscaler = artKey === 'c4f16_dn' ? 'artcnn_dn' : 'artcnn';
          return out;
        }
        this.artSupported = false;
      }

      if (allowUpscale && this.cnnPrograms[upscaleKey]) {
        const upProgs = this.cnnPrograms[upscaleKey];
        const inputBeforeUp = curTex;
        for (const p of upProgs) {
          if (p.isFinal && p.isX2) {
            this.runPass(
              p, this.fboUpscaled, this.upW, this.upH, this.cnnW, this.cnnH,
              (b) => (b === 'MAIN' ? inputBeforeUp : this.cnnFbos[b].tex)
            );
          } else {
            this.runPass(
              p, this.cnnFbos[p.save].fbo, this.cnnW, this.cnnH, this.cnnW, this.cnnH,
              (b) => (b === 'MAIN' ? inputBeforeUp : this.cnnFbos[b].tex)
            );
          }
        }
        out.tex = this.texUpscaled;
        out.w = this.upW;
        out.h = this.upH;
        out.upscaled = true;
        out.upscaler = 'anime4k';
      }

      return out;
    }

    runBlurPipeline(sourceTex, threshold, fboA, texA, fboB, texB, vw, vh) {
      const gl = this.gl;
      this.unbindExtraUnits(1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
      gl.viewport(0, 0, this.fboW, this.fboH);
      gl.useProgram(this.progBright);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sourceTex);
      gl.uniform1i(this.uBright.uVideo, 0);
      gl.uniform2f(this.uBright.uTexel, 1 / vw, 1 / vh);
      gl.uniform1f(this.uBright.uThreshold, threshold);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboB);
      gl.useProgram(this.progBlur);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texA);
      gl.uniform1i(this.uBlur.uTex, 0);
      gl.uniform2f(this.uBlur.uDir, 1.35 / this.fboW, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fboA);
      gl.bindTexture(gl.TEXTURE_2D, texB);
      gl.uniform2f(this.uBlur.uDir, 0, 1.35 / this.fboH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    setAutoOffsets(offsets) {
      this.autoOffsets = offsets || null;
      if (this.enabled && this.mode === 'webgl2' && this.video.paused) {
        this.renderFrame();
      }
    }

    drawCompositePass(sourceTex, rawTex, cw, ch, vw, vh, t0) {
      const gl = this.gl;
      const mergeAuto = globalThis.CINEGRADE_AUTO?.mergeAutoOffsets;
      const p = (this.autoOffsets && mergeAuto) ? mergeAuto(this.params, this.autoOffsets) : this.params;
      gl.bindVertexArray(this.vao);

      // Optional Anime4K v4.0/v4.1 Mode A Neural Pipeline (Restore -> De-Ring -> 2x Upscale)
      let activeVideoTex = sourceTex;
      let activeW = vw;
      let activeH = vh;
      this.activeCnn = '';
      this.activeUpscaler = '';
      this.clamped = false;
      this.upscaled = false;
      this.outW = vw;
      this.outH = vh;

      const reqCnn = Math.round(p.cnnMode || 0);
      const restoreKey = reqCnn >= 4 ? 'gan_uul' : reqCnn === 3 ? 'vl' : reqCnn === 2 ? 'm' : reqCnn === 1 ? 's' : '';
      const wantRestore = Boolean(restoreKey && p.cnnStrength > 0.001);
      const wantUpscale = Boolean(p.upscaleX2);
      const upscalerMode = Math.round(p.upscalerMode || 0);

      if ((wantRestore || wantUpscale) && this.cnnSupported) {
        try {
          const res = this.runAnime4KPipeline(
            sourceTex,
            wantRestore ? restoreKey : '',
            p.cnnStrength,
            Boolean(p.clampHighlights),
            wantUpscale,
            upscalerMode,
            vw,
            vh
          );
          activeVideoTex = res.tex;
          activeW = res.w;
          activeH = res.h;
          this.activeCnn = res.cnn;
          this.activeUpscaler = res.upscaler || '';
          this.clamped = res.clamped;
          this.upscaled = res.upscaled;
          this.outW = res.w;
          this.outH = res.h;
        } catch (err) {
          console.warn('CineGrade Neural pipeline disabled:', err?.message || err);
          this.cnnSupported = false;
          this.artSupported = false;
          this.destroyCnnFbos();
          this.destroyArtFbos();
        }
      }

      // Optional Temporal Anti-Shimmer (stabilizes fine line boil on classic anime)
      if ((p.antiShimmer || 0) > 0.001 && this.cnnSupported && !this.video.paused) {
        activeVideoTex = this.runAntiShimmer(activeVideoTex, activeW, activeH, p.antiShimmer);
      } else if ((p.antiShimmer || 0) <= 0.001 && this.stabValid) {
        this.stabValid = false;
      }

      const needsGlow = (p.bloom > 0.001 || p.halation > 0.001 || p.godRays > 0.001);
      const needsBaseBlur = (Math.abs(p.clarity) > 0.001 || p.atmosphere > 0.001);

      if (needsGlow || needsBaseBlur) {
        this.ensureFbos(cw, ch);
      }
      if (needsGlow) {
        this.runBlurPipeline(activeVideoTex, 0.72, this.fboBloomA, this.texBloomA, this.fboBloomB, this.texBloomB, activeW, activeH);
      }
      if (needsBaseBlur) {
        this.runBlurPipeline(activeVideoTex, 0.0, this.fboBaseA, this.texBaseA, this.fboBaseB, this.texBaseB, activeW, activeH);
      }

      // Final screen pass
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, cw, ch);
      gl.useProgram(this.progGrade);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, activeVideoTex);
      gl.uniform1i(this.uGrade.uVideo, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, needsGlow && this.texBloomA ? this.texBloomA : activeVideoTex);
      gl.uniform1i(this.uGrade.uBloom, 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, needsBaseBlur && this.texBaseA ? this.texBaseA : activeVideoTex);
      gl.uniform1i(this.uGrade.uBlurBase, 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.customTex);
      gl.uniform1i(this.uGrade.uCustomTex, 3);

      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
      gl.uniform1i(this.uGrade.uLut, 4);

      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, rawTex);
      gl.uniform1i(this.uGrade.uRawVideo, 5);
      this.highWaterUnit = Math.max(this.highWaterUnit, 6);

      const u = this.uGrade;
      const uvr = this.uvRect || [0, 0, 1, 1];
      gl.uniform2f(u.uVideoTexel, 1 / activeW, 1 / activeH);
      gl.uniform2f(u.uCanvasSize, cw, ch);
      gl.uniform4f(u.uUvRect, uvr[0], uvr[1], uvr[2], uvr[3]);
      gl.uniform1f(u.uTime, (t0 - this.startTime) * 0.001);

      gl.uniform1f(u.uExposure, p.exposure);
      gl.uniform1f(u.uContrast, p.contrast);
      gl.uniform1f(u.uHighlights, p.highlights);
      gl.uniform1f(u.uShadows, p.shadows);
      gl.uniform1f(u.uWhites, p.whites);
      gl.uniform1f(u.uBlacks, p.blacks);
      gl.uniform1f(u.uGamma, p.gamma);

      gl.uniform1f(u.uTemperature, p.temperature);
      gl.uniform1f(u.uTint, p.tint);
      gl.uniform1f(u.uSaturation, p.saturation);
      gl.uniform1f(u.uVibrance, p.vibrance);

      gl.uniform1f(u.uShadowHue, p.shadowHue);
      gl.uniform1f(u.uShadowSat, p.shadowSat);
      gl.uniform1f(u.uHighlightHue, p.highlightHue);
      gl.uniform1f(u.uHighlightSat, p.highlightSat);
      gl.uniform1f(u.uSplitBalance, p.splitBalance);

      gl.uniform1f(u.uSharpen, p.sharpen);
      gl.uniform1f(u.uDenoise, p.denoise);
      gl.uniform1f(u.uDeband, p.deband);
      gl.uniform1f(u.uHalation, p.halation);
      gl.uniform1f(u.uBloomAmt, p.bloom);
      gl.uniform1f(u.uVignette, p.vignette);
      gl.uniform1f(u.uGrain, p.filmGrain);
      gl.uniform1f(u.uLetterbox, p.letterbox);

      gl.uniform1f(u.uLineDarken, p.lineDarken);
      gl.uniform1f(u.uLineThin, p.lineThin);
      gl.uniform1f(u.uClarity, p.clarity);
      gl.uniform1f(u.uAtmosphere, p.atmosphere);
      gl.uniform1f(u.uPaperTexture, p.paperTexture);
      gl.uniform1f(u.uChromaFringe, p.chromaFringe);
      gl.uniform1f(u.uGodRays, p.godRays);
      gl.uniform1f(u.uGodRayPos, p.godRayPos);

      const useTex = Boolean(p.textureEnabled && this.hasCustomTexReady);
      gl.uniform1i(u.uHasTexture, useTex ? 1 : 0);
      gl.uniform1f(u.uTexOpacity, p.textureOpacity);
      gl.uniform1i(u.uTexBlend, Math.round(p.textureBlend));
      gl.uniform1f(u.uTexScale, p.textureScale);

      const useLut = Boolean(p.lutEnabled && this.lutMeta && this.activeLutId);
      gl.uniform1i(u.uHasLut, useLut ? 1 : 0);
      if (useLut) {
        gl.uniform1f(u.uLutSize, this.lutMeta.size);
        gl.uniform1f(u.uLutStrength, p.lutStrength);
        gl.uniform3fv(u.uLutMin, this.lutMeta.domainMin);
        gl.uniform3fv(u.uLutMax, this.lutMeta.domainMax);
      }

      gl.uniform1i(u.uCompareEnabled, p.compareEnabled ? 1 : 0);
      gl.uniform1f(u.uCompareSplit, Math.max(0, Math.min(1, p.compareSplit / 100)));

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      const now = performance.now();
      this.lastRenderMs = now - t0;
      this.frameTimes.push(now);
      while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) {
        this.frameTimes.shift();
      }
      if (now - this.lastTelemetryPush > 450) {
        this.emitTelemetry(false);
        this.lastTelemetryPush = now;
      }
    }

    renderFrame(isNewDecodedFrame = false) {
      if (!this.gl || !this.canvas || !this.enabled) return;
      if (this.video.readyState < 2 || !this.video.videoWidth) return;

      if (this.checkDrm()) {
        this.stop();
        this.mode = 'drm';
        this.reason = 'Hardware DRM blocks pixel shaders';
        this.emitTelemetry(true);
        return;
      }

      const t0 = performance.now();
      const gl = this.gl;
      this.syncGeometry();
      if (this.canvas.style.display === 'none') return;

      const cw = this.canvas.width;
      const ch = this.canvas.height;
      const vw = this.video.videoWidth;
      const vh = this.video.videoHeight;
      const wantSmooth = Boolean(this.params.smoothMotion && this.cnnSupported && !this.video.paused && !this.video.ended);

      if (isNewDecodedFrame || !this.hasUploadedOnce) {
        this.cancelPendingF1();

        if (isNewDecodedFrame && this.lastDecodedTs > 0) {
          const dt = t0 - this.lastDecodedTs;
          if (dt > 12 && dt < 120) {
            this.frameIntervalMs = this.frameIntervalMs * 0.72 + dt * 0.28;
          }
        }
        this.lastDecodedTs = t0;

        if (wantSmooth && this.hasUploadedOnce) {
          if (this.interpW > 0 && (vw !== this.interpW || vh !== this.interpH)) {
            this.destroyFlowFbos();
            this.hasPrevRaw = false;
          } else {
            this.rawIdx ^= 1;
            this.hasPrevRaw = true;
          }
        } else if (!wantSmooth) {
          this.hasPrevRaw = false;
        }

        const targetRaw = this.activeRawTex();
        try {
          gl.bindTexture(gl.TEXTURE_2D, targetRaw);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
          this.hasUploadedOnce = true;
        } catch (err) {
          const msg = String(err?.name || err?.message || err);
          if (msg.includes('SecurityError') || msg.includes('taint') || msg.includes('cross-origin')) {
            this.fallbackToCss('CORS stream — using CSS fallback');
          } else {
            this.fallbackToCss(`Video upload error: ${msg}`);
          }
          return;
        }

        // Strict forward chronological order: show F0.5 now, then F1 VSync-aligned via rAF!
        if (wantSmooth && this.hasPrevRaw && this.frameIntervalMs >= 26) {
          const prevTex = this.previousRawTex();
          const currTex = targetRaw;
          const midTex = this.runOpticalFlowMidpoint(prevTex, currTex, vw, vh);
          if (midTex) {
            this.interpolated = true;
            this.drawCompositePass(midTex, currTex, cw, ch, vw, vh, t0);
            const halfMs = Math.max(12, Math.min(24, this.frameIntervalMs * 0.5));
            this.schedulePendingF1(currTex, vw, vh, t0 + halfMs);
            return;
          }
        }
      }

      if (!wantSmooth) this.cancelPendingF1();
      this.interpolated = Boolean(wantSmooth && this.hasPrevRaw && this.frameIntervalMs >= 26);
      const currRaw = this.activeRawTex();
      this.drawCompositePass(currRaw, currRaw, cw, ch, vw, vh, t0);
    }

    setExternalDriven(on, meta) {
      this.externalDriven = Boolean(on);
      if (meta !== undefined) this.externalMeta = meta;
      if (this.externalDriven) {
        this.stopLoop();
      } else if (this.enabled && this.mode === 'webgl2' && !this.video.paused && !this.video.ended && !this.running) {
        this.running = true;
        this.scheduleNext();
      }
    }

    uploadRawSnapshot(videoEl) {
      if (!this.gl || !this.prevVideoTex || !videoEl || videoEl.readyState < 2) return;
      const gl = this.gl;
      try {
        gl.bindTexture(gl.TEXTURE_2D, this.prevVideoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, videoEl);
        this.hasPrevRaw = true;
      } catch {
        // ignore transient frame read errors
      }
    }

    renderExternalCanvas(extCanvas, vw, vh, meta) {
      if (!this.gl || !this.canvas || !this.enabled || this.mode !== 'webgl2' || !extCanvas) return;
      if (this.checkDrm()) {
        this.stop();
        this.mode = 'drm';
        this.reason = 'Hardware DRM blocks pixel shaders';
        this.emitTelemetry(true);
        return;
      }
      const t0 = performance.now();
      const gl = this.gl;
      this.syncGeometry();
      if (this.canvas.style.display === 'none') return;

      this.externalMeta = meta || this.externalMeta;
      this.interpolated = Boolean(meta?.interpolated);
      try {
        gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, extCanvas);
        this.hasUploadedOnce = true;
      } catch (err) {
        const msg = String(err?.name || err?.message || err);
        this.fallbackToCss(`WebGPU->WebGL2 handoff failed: ${msg}`);
        return;
      }

      const rawTex = (this.params.compareEnabled && this.hasPrevRaw) ? this.prevVideoTex : this.videoTex;
      this.drawCompositePass(this.videoTex, rawTex, this.canvas.width, this.canvas.height, vw, vh, t0);
    }

    emitTelemetry(force) {
      if (!force && !this.onTelemetry) return;
      this.onTelemetry({
        mode: this.mode,
        reason: this.reason,
        activeCnn: this.mode === 'webgl2' ? this.activeCnn : '',
        activeUpscaler: this.mode === 'webgl2' ? this.activeUpscaler : '',
        artSupported: this.gl ? this.artSupported : undefined,
        clamped: this.mode === 'webgl2' ? this.clamped : false,
        upscaled: this.mode === 'webgl2' ? this.upscaled : false,
        interpolated: this.mode === 'webgl2' ? this.interpolated : false,
        motionDriven: this.externalDriven,
        motionFactor: this.externalMeta?.factor || 1,
        cnnSupported: this.gl ? this.cnnSupported : undefined,
        cnnWidth: this.cnnW,
        cnnHeight: this.cnnH,
        outWidth: this.outW || this.video.videoWidth || 0,
        outHeight: this.outH || this.video.videoHeight || 0,
        fps: this.mode === 'webgl2' ? this.frameTimes.length : 0,
        renderMs: this.mode === 'webgl2' ? Number(this.lastRenderMs.toFixed(2)) : 0,
        width: this.video.videoWidth || 0,
        height: this.video.videoHeight || 0
      });
    }

    stopLoop() {
      this.running = false;
      this.cancelPendingF1();
      if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = 0; }
      if (this.rvfcId && typeof this.video.cancelVideoFrameCallback === 'function') {
        try { this.video.cancelVideoFrameCallback(this.rvfcId); } catch { /* ignore */ }
        this.rvfcId = 0;
      }
    }

    unmountCanvas() {
      if (this.canvas && this.canvas.parentElement) {
        this.canvas.parentElement.removeChild(this.canvas);
      }
    }

    stop() {
      this.stopLoop();
      this.restoreOrigFilter();
      this.unmountCanvas();
      if (this.resizeObs) { this.resizeObs.disconnect(); this.resizeObs = null; }
      window.removeEventListener('resize', this.onScrollOrResize);
      window.removeEventListener('scroll', this.onScrollOrResize);
    }

    destroy() {
      this.stop();
      if (this.gl) {
        this.destroyFbos();
        this.destroyCnnFbos();
        this.destroyArtFbos();
        this.destroyStabFbos();
        this.destroyFlowFbos();
        for (const plist of Object.values(this.cnnPrograms)) {
          for (const p of plist) if (p.prog) this.gl.deleteProgram(p.prog);
        }
        this.cnnPrograms = {};
        for (const plist of Object.values(this.artPrograms)) {
          for (const p of plist) if (p.prog) this.gl.deleteProgram(p.prog);
        }
        this.artPrograms = {};
        if (this.videoTex) this.gl.deleteTexture(this.videoTex);
        if (this.prevVideoTex) this.gl.deleteTexture(this.prevVideoTex);
        if (this.customTex) this.gl.deleteTexture(this.customTex);
        if (this.lutTex) this.gl.deleteTexture(this.lutTex);
        if (this.vbo) this.gl.deleteBuffer(this.vbo);
        if (this.vao) this.gl.deleteVertexArray(this.vao);
        if (this.progBright) this.gl.deleteProgram(this.progBright);
        if (this.progBlur) this.gl.deleteProgram(this.progBlur);
        if (this.progGrade) this.gl.deleteProgram(this.progGrade);
        if (this.progStab) this.gl.deleteProgram(this.progStab);
        if (this.progDown) this.gl.deleteProgram(this.progDown);
        if (this.progFlow) this.gl.deleteProgram(this.progFlow);
        if (this.progFlowSmooth) this.gl.deleteProgram(this.progFlowSmooth);
        if (this.progSceneDiff) this.gl.deleteProgram(this.progSceneDiff);
        if (this.progInterp) this.gl.deleteProgram(this.progInterp);
        this.gl = null;
      }
      if (this.canvas) {
        this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
        this.canvas = null;
      }
    }
  }

  globalThis.CINEGRADE_ENGINE = Object.freeze({ VideoGradeEngine, buildCssFilter });
})();
