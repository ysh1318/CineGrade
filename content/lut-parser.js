/* CineGrade .cube 3D LUT parser with base64 RGBA8 packing for WebGL2 sampler3D. */
(() => {
  if (globalThis.CINEGRADE_LUT) return;

  function clampByte(v) {
    const n = Math.round(v * 255);
    return n < 0 ? 0 : n > 255 ? 255 : n;
  }

  function bytesToBase64(bytes) {
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
    }
    return btoa(parts.join(''));
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /**
   * Parses an Adobe/Resolve .cube 3D LUT file into packed RGBA8 bytes (safe for
   * WebGL2 gl.RGBA8 TEXTURE_3D with linear filtering on all GPUs).
   */
  function parseCube(text, fallbackName = 'Custom LUT') {
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('LUT file is empty.');
    }

    const lines = text.split(/\r?\n/);
    let size = 0;
    let title = '';
    let domainMin = [0, 0, 0];
    let domainMax = [1, 1, 1];
    const triplets = [];

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim();
      if (!raw || raw.startsWith('#')) continue;

      if (raw.startsWith('TITLE')) {
        const match = raw.match(/TITLE\s+"?([^"]+)"?/i);
        if (match && match[1]) title = match[1].trim();
        continue;
      }
      if (raw.startsWith('LUT_1D_SIZE')) {
        throw new Error('1D LUTs are not supported yet — please import a 3D .cube LUT (LUT_3D_SIZE).');
      }
      if (raw.startsWith('LUT_3D_SIZE')) {
        const parts = raw.split(/\s+/);
        size = Number(parts[1]);
        if (!Number.isInteger(size) || size < 2 || size > 65) {
          throw new Error(`Invalid LUT_3D_SIZE "${parts[1]}". Expected integer between 2 and 65.`);
        }
        continue;
      }
      if (raw.startsWith('DOMAIN_MIN')) {
        const vals = raw.split(/\s+/).slice(1).map(Number);
        if (vals.length === 3 && vals.every(Number.isFinite)) domainMin = vals;
        continue;
      }
      if (raw.startsWith('DOMAIN_MAX')) {
        const vals = raw.split(/\s+/).slice(1).map(Number);
        if (vals.length === 3 && vals.every(Number.isFinite)) domainMax = vals;
        continue;
      }
      if (
        raw.startsWith('LUT_3D_INPUT_RANGE') ||
        raw.startsWith('LUT_1D_INPUT_RANGE')
      ) {
        continue;
      }

      const nums = raw.split(/\s+/);
      if (nums.length >= 3) {
        const r = Number(nums[0]);
        const g = Number(nums[1]);
        const b = Number(nums[2]);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          triplets.push(r, g, b);
        }
      }
    }

    if (!size) {
      throw new Error('Missing LUT_3D_SIZE header in .cube file.');
    }
    for (let c = 0; c < 3; c++) {
      if (!(domainMax[c] > domainMin[c])) {
        throw new Error(`Invalid LUT domain on channel ${c}: DOMAIN_MAX must exceed DOMAIN_MIN.`);
      }
    }

    const expected = size * size * size;
    const got = triplets.length / 3;
    if (got !== expected) {
      throw new Error(`Expected ${expected} RGB entries for ${size}³ LUT, found ${got}.`);
    }

    // Store compact RGB bytes in storage; expand to RGBA8 on GPU upload to save 25% quota.
    const rgb = new Uint8Array(expected * 3);
    for (let i = 0; i < triplets.length; i++) {
      rgb[i] = clampByte(triplets[i]);
    }

    const cleanName = (title || fallbackName).replace(/\.cube$/i, '').slice(0, 48);
    return {
      id: `lut_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      size,
      domainMin,
      domainMax,
      dataB64: bytesToBase64(rgb),
      createdAt: Date.now()
    };
  }

  function decodeLutToRGBA(lutEntry) {
    const rgb = base64ToBytes(lutEntry.dataB64);
    const count = lutEntry.size * lutEntry.size * lutEntry.size;
    if (rgb.length !== count * 3) {
      throw new Error('Corrupt LUT byte payload.');
    }
    const rgba = new Uint8Array(count * 4);
    for (let i = 0, j = 0; i < count; i++, j += 3) {
      const o = i * 4;
      rgba[o] = rgb[j];
      rgba[o + 1] = rgb[j + 1];
      rgba[o + 2] = rgb[j + 2];
      rgba[o + 3] = 255;
    }
    return rgba;
  }

  globalThis.CINEGRADE_LUT = Object.freeze({
    parseCube,
    decodeLutToRGBA,
    bytesToBase64,
    base64ToBytes
  });
})();
