// ==== Rendering: world, track dressing, car models (three r160) ============
// World mapping: sim (x, y) -> three (x, height, -y).
const W = (x, y, h = 0) => new THREE.Vector3(x, h, -y);
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const GFX = { maxAniso: 8 };
// The colour grade lives in the film tone curve, so every quality level gets it exactly once and it costs no extra pass
// (Low draws straight to the screen; Medium and up apply it in the final grade pass, see setupComposer). Worked out in
// display space: a soft S-curve, vibrance that lifts dull colours (sky, grass) more than already-strong liveries, and
// warm highlights over cool shadows.
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment
  .replace('vec3 ACESFilmicToneMapping( vec3 color ) {', 'vec3 ACESFilmicToneMapping0( vec3 color ) {') + `
vec3 ACESFilmicToneMapping( vec3 color ) {
  vec3 c = clamp( ACESFilmicToneMapping0( color ), 0.0, 1.0 );
  vec3 g = pow( c, vec3( 1.0 / 2.2 ) );
  g = mix( g, g * g * ( 3.0 - 2.0 * g ), 0.30 );
  float l = dot( g, vec3( 0.299, 0.587, 0.114 ) ), sat = max( g.r, max( g.g, g.b ) ) - min( g.r, min( g.g, g.b ) );
  g = mix( vec3( l ), g, 1.10 + 0.22 * ( 1.0 - sat ) );
  g *= mix( vec3( 0.965, 0.99, 1.045 ), vec3( 1.035, 1.0, 0.965 ), smoothstep( 0.2, 0.8, l ) );
  return pow( clamp( g, 0.0, 1.0 ), vec3( 2.2 ) );
}`;

function canvasTex(w, h, draw, opts = {}) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = opts.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.colorSpace = opts.linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  t.anisotropy = GFX.maxAniso;
  if (opts.noFlip) t.flipY = false;
  return t;
}
// see-through cut-out pictures (grass blades, leaves, needles, fronds). A canvas stores black in every clear pixel, so
// the smaller copies the GPU makes for distant use averaged toward black and lost their solid pixels: a tuft or a tree
// turned into a dark, thinning smudge. The copies are made here instead: colour averaged over the solid pixels only
// (clear pixels take the colour next to them), and each copy's alpha scaled so the same share stays solid at the
// cut-out level. Same size and the same cost to draw as before
function cutoutTex(t, cut) {
  const c = t.image, w = c.width, h = c.height, src = c.getContext('2d').getImageData(0, 0, w, h).data;
  let W = w, H = h, A = new Float32Array(W * H), C = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { // bottom row first (a canvas texture is flipped on upload, data is not)
    const i = y * W + x, s4 = ((H - 1 - y) * W + x) * 4; A[i] = src[s4 + 3] / 255;
    for (let k = 0; k < 3; k++) C[i * 3 + k] = src[s4 + k] / 255;
  }
  // clear pixels: spread the colour of their solid neighbours outward a few pixels, then the overall mean
  let filled = new Uint8Array(W * H), mean = [0, 0, 0], mw = 0;
  for (let i = 0; i < W * H; i++) if (A[i] > 0.02) { filled[i] = 1; for (let k = 0; k < 3; k++) mean[k] += C[i * 3 + k] * A[i]; mw += A[i]; }
  mean = mean.map((v) => (mw ? v / mw : 0.4));
  for (let pass = 0; pass < 6; pass++) {
    const next = filled.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (filled[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = (x + dx + W) % W, yy = (y + dy + H) % H, j = yy * W + xx; if (filled[j]) { r += C[j * 3]; g += C[j * 3 + 1]; b += C[j * 3 + 2]; n++; } }
      if (n) { C[i * 3] = r / n; C[i * 3 + 1] = g / n; C[i * 3 + 2] = b / n; next[i] = 1; }
    }
    filled = next;
  }
  for (let i = 0; i < W * H; i++) if (!filled[i]) for (let k = 0; k < 3; k++) C[i * 3 + k] = mean[k];
  const share = (a) => { let n = 0; for (let i = 0; i < a.length; i++) if (a[i] > cut) n++; return n / a.length; };
  const want = share(A), mips = [];
  const pack = () => { const d = new Uint8Array(W * H * 4); for (let i = 0; i < W * H; i++) { for (let k = 0; k < 3; k++) d[i * 4 + k] = Math.round(Math.min(1, C[i * 3 + k]) * 255); d[i * 4 + 3] = Math.round(Math.min(1, A[i]) * 255); } mips.push({ data: d, width: W, height: H }); };
  pack();
  while (W > 1 || H > 1) {
    const w2 = Math.max(1, W >> 1), h2 = Math.max(1, H >> 1), A2 = new Float32Array(w2 * h2), C2 = new Float32Array(w2 * h2 * 3);
    for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
      let a = 0, n = 0, r = 0, g = 0, b = 0, pr = 0, pg = 0, pb = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const xx = Math.min(W - 1, x * 2 + dx), yy = Math.min(H - 1, y * 2 + dy), j = yy * W + xx, aj = A[j];
        a += aj; n++; r += C[j * 3] * aj; g += C[j * 3 + 1] * aj; b += C[j * 3 + 2] * aj; pr += C[j * 3]; pg += C[j * 3 + 1]; pb += C[j * 3 + 2];
      }
      const i = y * w2 + x; A2[i] = a / n;
      if (a > 1e-4) { C2[i * 3] = r / a; C2[i * 3 + 1] = g / a; C2[i * 3 + 2] = b / a; } else { C2[i * 3] = pr / n; C2[i * 3 + 1] = pg / n; C2[i * 3 + 2] = pb / n; }
    }
    // keep the solid share: the alpha that is the (1 - want) quantile is lifted to the cut-out level
    if (want > 0 && w2 * h2 > 4) {
      const sorted = Float32Array.from(A2).sort(), q = sorted[Math.min(sorted.length - 1, Math.floor((1 - want) * sorted.length))];
      const k = q > 1e-3 ? Math.min(4, Math.max(1, (cut + 0.01) / q)) : 1;
      for (let i = 0; i < A2.length; i++) A2[i] = Math.min(1, A2[i] * k);
    }
    W = w2; H = h2; A = A2; C = C2; pack();
  }
  const d = new THREE.DataTexture(mips[0].data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  d.mipmaps = mips; d.generateMipmaps = false; d.minFilter = THREE.LinearMipmapLinearFilter; d.magFilter = THREE.LinearFilter;
  d.wrapS = t.wrapS; d.wrapT = t.wrapT; d.colorSpace = t.colorSpace; d.anisotropy = t.anisotropy; d.needsUpdate = true;
  t.dispose();
  return d;
}
function makeNoise(seed) {
  const rng = mulberry32(seed), P = new Float32Array(256 * 256);
  for (let i = 0; i < P.length; i++) P[i] = rng();
  const at = (x, y) => P[((y & 255) << 8) | (x & 255)];
  const sm = (t) => t * t * (3 - 2 * t);
  const n2 = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = sm(x - xi), yf = sm(y - yi);
    return lerp(lerp(at(xi, yi), at(xi + 1, yi), xf), lerp(at(xi, yi + 1), at(xi + 1, yi + 1), xf), yf);
  };
  const fbm = (x, y, oct = 5) => { let a = 0, amp = 0.5, f = 1; for (let o = 0; o < oct; o++) { a += amp * n2(x * f, y * f); f *= 2; amp *= 0.5; } return a; };
  return { n2, fbm };
}
const HASH = { hash: (i, j, o) => { let h = Math.imul(i * 374761393 + j * 668265263 + o * 1013904223, 1274126177); h = (h ^ (h >>> 13)) >>> 0; return (Math.imul(h, 1103515245) >>> 0) / 4294967296; } };
// tileable fbm over a period (for seamless textures)
function tileFbm(x, y, period, oct) {
  let a = 0, amp = 0.5, f = 1;
  const s = (t) => t * t * (3 - 2 * t);
  for (let o = 0; o < oct; o++) {
    const p = period * f, X = x * f, Y = y * f, xi = Math.floor(X), yi = Math.floor(Y), xf = s(X - xi), yf = s(Y - yi);
    const h = (i, j) => HASH.hash(((i % p) + p) % p, ((j % p) + p) % p, o);
    a += amp * lerp(lerp(h(xi, yi), h(xi + 1, yi), xf), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), xf), yf);
    f *= 2; amp *= 0.5;
  }
  return a;
}
// albedo + normal + roughness maps from a tileable height function
function pbrSet(size, heightFn, colorFn, roughFn, opts = {}) {
  const H = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) H[y * size + x] = heightFn(x / size, y / size);
  const mk = (fill, linear) => canvasTex(size, size, (g) => { const id = g.createImageData(size, size); fill(id.data); g.putImageData(id, 0, 0); }, { linear });
  const albedo = mk((d) => { for (let i = 0; i < size * size; i++) { const c = colorFn(H[i], (i % size) / size, Math.floor(i / size) / size); d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255; } });
  const st = opts.normalStrength || 2;
  const normal = mk((d) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x, l = H[y * size + ((x - 1 + size) % size)], r = H[y * size + ((x + 1) % size)], u = H[((y - 1 + size) % size) * size + x], dn = H[((y + 1) % size) * size + x];
      const nx = (l - r) * st, ny = (dn - u) * st, len = Math.hypot(nx, ny, 1);
      d[i * 4] = (nx / len * 0.5 + 0.5) * 255; d[i * 4 + 1] = (ny / len * 0.5 + 0.5) * 255; d[i * 4 + 2] = (1 / len * 0.5 + 0.5) * 255; d[i * 4 + 3] = 255;
    }
  }, true);
  const rough = roughFn ? mk((d) => { for (let i = 0; i < size * size; i++) { const v = roughFn(H[i]) * 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; } }, true) : null;
  return { albedo, normal, rough };
}
function noiseFill(g, w, h, base, amp, n, rng, size = 1) {
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) { const v = (rng() - 0.5) * amp; g.fillStyle = v > 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`; g.fillRect(rng() * w, rng() * h, size + rng() * size, size + rng() * size); }
}
const CLONES = new WeakMap();
const rep = (t, x, y) => { const c = t.clone(); c.needsUpdate = true; c.repeat.set(x, y); if (!CLONES.has(t)) CLONES.set(t, []); CLONES.get(t).push(c); return c; };
// swap the procedural ground textures for the bundled CC0 photo scans once they decode (clones made by rep follow)
function applyPhotoTextures(tx) {
  if (typeof PHOTO_TEX === 'undefined') return;
  for (const [k, uri] of Object.entries(PHOTO_TEX)) {
    const t = tx[k]; if (!t) continue;
    const img = new Image();
    img.onload = () => { for (const u of [t, ...(CLONES.get(t) || [])]) { u.dispose(); u.image = img; u.needsUpdate = true; } }; // dispose first: GPU storage is sized for the old image
    img.src = uri;
  }
}

// PC High/Ultra: the same ground textures at 2K, fetched from the site's hq/ folder after the menu is up.
// Each image replaces the bundled one (and every repeated clone of it) as soon as it decodes; missing files are skipped.
function applyHQTextures(tx) {
  if (typeof PHOTO_TEX === 'undefined') return;
  for (const k of Object.keys(PHOTO_TEX)) {
    const t = tx[k]; if (!t) continue;
    const img = new Image(); img.decoding = 'async';
    img.onload = () => { for (const u of [t, ...(CLONES.get(t) || [])]) { u.dispose(); u.image = img; u.anisotropy = Math.min(GFX.maxAniso, u.userData.maxAniso || 16); u.needsUpdate = true; } };
    img.src = 'hq/' + k + '.jpg';
  }
}

function makeGarageTex() {
  return canvasTex(2048, 256, (g, w, h) => {
    g.fillStyle = '#eceef0'; g.fillRect(0, 0, w, h);
    const bw = w / TEAMS.length;
    TEAMS.forEach((t, i) => {
      g.fillStyle = '#16181c'; g.fillRect(i * bw + 8, 54, bw - 16, h - 54);
      g.fillStyle = t.c1; g.fillRect(i * bw + 8, 14, bw - 16, 36); g.fillStyle = t.c2; g.fillRect(i * bw + 8, 46, bw - 16, 5);
      g.fillStyle = '#fff'; g.font = '700 22px "Saira Condensed", Arial Narrow, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t.name.toUpperCase(), i * bw + bw / 2, 32);
      const inner = g.createLinearGradient(0, 60, 0, h); inner.addColorStop(0, '#d9dde2'); inner.addColorStop(1, '#8c939c'); g.fillStyle = inner; g.fillRect(i * bw + 14, 62, bw - 28, h - 66);
      g.fillStyle = t.c1; g.fillRect(i * bw + 14, h - 40, bw - 28, 34);
    });
  });
}

// ---- city buildings: one image holding 16 tiles (4 x 4), every tile painted in metres ----
// upper floors: 2 window bays x 2 storeys (7 x 6.4 m); ground floors 7 x 4.5 m; a roof, a blank side wall and roof tiles.
// The alpha channel marks glass: the shader makes it glossy (it reflects the sky) and lights some windows at night.
// Original designs only: no real brands or landmarks.
const FACADE = { APT: 0, OCHRE: 1, HOTEL: 2, STONE: 3, GLASS: 4, MODERN: 5, OFFICE: 6, PASTEL: 7, CAFE: 8, SHOP: 9, ARCH: 10, LOBBY: 11, ROOF: 12, RUSTIC: 13, SIDE: 14, TILES: 15 };
function facadeAtlas(S) {
  return memoTex('facade' + S, () => {
    const C = S / 4, rng = mulberry32(4242);
    const cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d');
    const mc = document.createElement('canvas'); mc.width = mc.height = S; const mg = mc.getContext('2d'); mg.fillStyle = '#000'; mg.fillRect(0, 0, S, S);
    // draw inside tile k in metres (cw x ch), y up from the tile's bottom edge; mg is the glass mask
    const tile = (k, cw, ch, fn) => {
      const x0 = (k % 4) * C, y0 = Math.floor(k / 4) * C;
      for (const ctx of [g, mg]) { ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, C, C); ctx.clip(); ctx.setTransform(C / cw, 0, 0, -C / ch, x0, y0 + C); }
      fn(cw, ch); g.restore(); mg.restore();
    };
    const R = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
    const glass = (x, y, w, h, top = '#7d98ab', bot = '#2a3742') => { const gr = g.createLinearGradient(0, y + h, 0, y); gr.addColorStop(0, top); gr.addColorStop(1, bot); g.fillStyle = gr; g.fillRect(x, y, w, h); mg.fillStyle = '#fff'; mg.fillRect(x, y, w, h); };
    const speckle = (cw, ch, n, a) => { for (let i = 0; i < n; i++) { g.fillStyle = rng() < 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a * 0.8})`; g.fillRect(rng() * cw, rng() * ch, 0.05 + rng() * 0.12, 0.05 + rng() * 0.12); } };
    const stains = (cw, ch) => { for (let i = 0; i < 6; i++) { const x = rng() * cw, gr = g.createLinearGradient(0, ch, 0, 0); gr.addColorStop(0, 'rgba(60,50,40,0.10)'); gr.addColorStop(1, 'rgba(60,50,40,0)'); g.fillStyle = gr; g.fillRect(x, 0, 0.3 + rng() * 0.6, ch); } };
    const text = (str, x, y, size, col, font = '700') => { g.save(); g.scale(1, -1); g.fillStyle = col; g.font = `${font} ${size}px "Saira Condensed", "Arial Narrow", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(str, x, -y); g.restore(); };
    const sill = (x, y, w) => R(x - 0.08, y - 0.12, w + 0.16, 0.12, 'rgba(255,255,255,0.55)');
    const shutter = (x, y, w, h, col, open) => { R(x, y, w, h, col); for (let k = 0.12; k < h; k += 0.12) R(x + 0.04, y + k, w - 0.08, 0.035, 'rgba(0,0,0,0.22)'); if (!open) R(x + w / 2 - 0.01, y, 0.02, h, 'rgba(0,0,0,0.35)'); };
    const rail = (x, y, w, h = 0.95) => { R(x, y + h - 0.05, w, 0.05, '#23262a'); R(x, y, w, 0.04, '#23262a'); for (let k = 0; k <= w; k += 0.12) R(x + k, y, 0.025, h, '#2c3035'); };
    // 0: Mediterranean apartments, cream render, green shutters, small iron balconies
    tile(FACADE.APT, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#efe4cf'); speckle(W, H, 500, 0.05); stains(W, H);
      for (let f = 0; f < 2; f++) { const y = f * 3.2; R(0, y + 3.05, W, 0.15, '#f7f0e2'); R(0, y + 3.0, W, 0.05, 'rgba(0,0,0,0.12)');
        for (let b = 0; b < 2; b++) { const x = b * 3.5 + 1.2; glass(x, y + 0.75, 1.1, 1.85); R(x + 0.53, y + 0.75, 0.04, 1.85, '#e9e4da'); R(x - 0.06, y + 0.72, 1.22, 0.05, '#e9e4da'); shutter(x - 0.6, y + 0.75, 0.55, 1.85, '#3d6b4c', true); shutter(x + 1.15, y + 0.75, 0.55, 1.85, '#3d6b4c', true); if (f === 1 || b === 0) rail(x - 0.1, y + 0.55, 1.3, 0.9); else sill(x, y + 0.75, 1.1); }
      }
    });
    // 1: ochre apartments with full-width balconies and french windows
    tile(FACADE.OCHRE, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#d6a463'); speckle(W, H, 500, 0.06); stains(W, H);
      for (let f = 0; f < 2; f++) { const y = f * 3.2;
        R(0, y + 0.0, W, 0.22, '#c9c3b8'); R(0, y - 0.18, W, 0.18, 'rgba(0,0,0,0.25)');
        for (let b = 0; b < 2; b++) { const x = b * 3.5 + 1.0; glass(x, y + 0.25, 1.5, 2.35); R(x + 0.73, y + 0.25, 0.04, 2.35, '#ddd4c4'); shutter(x - 0.42, y + 0.25, 0.4, 2.35, '#7a4a2a', true); shutter(x + 1.52, y + 0.25, 0.4, 2.35, '#7a4a2a', rng() < 0.5); }
        rail(0, y + 0.22, W, 1.0);
      }
    });
    // 2: hotel: pale stone in courses, framed windows with pediments, a band every floor
    tile(FACADE.HOTEL, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#e8decc'); for (let y = 0.4; y < H; y += 0.4) R(0, y, W, 0.03, 'rgba(120,100,80,0.18)'); speckle(W, H, 300, 0.04);
      for (let f = 0; f < 2; f++) { const y = f * 3.2; R(0, y + 2.95, W, 0.22, '#f3ece0'); R(0, y + 2.92, W, 0.04, 'rgba(0,0,0,0.18)');
        for (let b = 0; b < 2; b++) { const x = b * 3.5 + 1.15; R(x - 0.16, y + 0.55, 1.52, 2.18, '#f6f1e8'); glass(x, y + 0.68, 1.2, 1.9); R(x + 0.58, y + 0.68, 0.04, 1.9, '#f6f1e8'); R(x - 0.05, y + 1.62, 1.3, 0.04, '#f6f1e8');
          g.fillStyle = '#f6f1e8'; g.beginPath(); g.moveTo(x - 0.25, y + 2.62); g.lineTo(x + 0.6, y + 2.88); g.lineTo(x + 1.45, y + 2.62); g.fill(); if (f === 0) rail(x - 0.1, y + 0.45, 1.4, 0.8); }
      }
    });
    // 3: older stone block: arched windows, rustication, a heavy cornice
    tile(FACADE.STONE, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#c8bba3'); for (let y = 0.45; y < H; y += 0.45) R(0, y, W, 0.035, 'rgba(70,55,40,0.22)'); speckle(W, H, 600, 0.06); stains(W, H);
      R(0, 6.05, W, 0.35, '#d8cdb8'); R(0, 6.0, W, 0.06, 'rgba(0,0,0,0.3)');
      for (let f = 0; f < 2; f++) { const y = f * 3.2;
        for (let b = 0; b < 2; b++) { const x = b * 3.5 + 1.2, w = 1.1, h = 1.7; R(x - 0.12, y + 0.6, w + 0.24, h + 0.15, '#ddd2bd'); g.beginPath(); g.arc(x + w / 2, y + 0.75 + h, w / 2 + 0.12, 0, Math.PI); g.fillStyle = '#ddd2bd'; g.fill();
          glass(x, y + 0.75, w, h); g.beginPath(); g.arc(x + w / 2, y + 0.75 + h, w / 2, 0, Math.PI); g.fillStyle = '#56697a'; g.fill(); mg.beginPath(); mg.arc(x + w / 2, y + 0.75 + h, w / 2, 0, Math.PI); mg.fillStyle = '#fff'; mg.fill(); sill(x, y + 0.75, w); }
      }
    });
    // 4: glass office tower: curtain wall, mullions every 1.75 m, a dark band at each floor
    tile(FACADE.GLASS, 7, 6.4, (W, H) => {
      for (let f = 0; f < 2; f++) { const y = f * 3.2; glass(0, y + 0.55, W, 2.65, '#9fc0d0', '#3a5868'); R(0, y, W, 0.55, '#33424d'); R(0, y + 0.53, W, 0.05, '#9aa4ab'); }
      for (let x = 0; x <= W; x += 1.75) R(x - 0.04, 0, 0.08, H, '#8f9aa2');
    });
    // 5: modern residential: white, wide windows, deep balconies with glass rails
    tile(FACADE.MODERN, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#f2f2ef'); speckle(W, H, 200, 0.03);
      for (let f = 0; f < 2; f++) { const y = f * 3.2; R(0, y, W, 0.28, '#d9dbdc'); R(0, y + 0.28, W, 0.1, 'rgba(0,0,0,0.25)');
        glass(0.35, y + 0.55, 2.8, 2.3, '#aac3d0', '#34444f'); glass(3.85, y + 0.55, 2.8, 2.3, '#aac3d0', '#34444f'); R(1.73, y + 0.55, 0.05, 2.3, '#e6e6e3'); R(5.23, y + 0.55, 0.05, 2.3, '#e6e6e3');
        R(0, y + 0.28, W, 1.0, 'rgba(190,215,225,0.28)'); R(0, y + 1.25, W, 0.04, 'rgba(255,255,255,0.7)'); }
    });
    // 6: office: concrete panels, punched windows
    tile(FACADE.OFFICE, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#b8bcc0'); speckle(W, H, 400, 0.05);
      for (let f = 0; f < 2; f++) { const y = f * 3.2; R(0, y + 3.17, W, 0.03, 'rgba(0,0,0,0.25)');
        for (let k = 0; k < 4; k++) { const x = 0.25 + k * 1.75; glass(x, y + 0.85, 1.25, 1.65, '#8fa7b6', '#2c3a44'); R(x - 0.03, y + 0.8, 1.31, 0.06, '#d4d7da'); } }
      for (let x = 0; x <= W; x += 3.5) R(x - 0.015, 0, 0.03, H, 'rgba(0,0,0,0.2)');
    });
    // 7: pastel apartments: louvred shutters, some closed
    tile(FACADE.PASTEL, 7, 6.4, (W, H) => {
      R(0, 0, W, H, '#e9b8a2'); speckle(W, H, 500, 0.05); stains(W, H);
      for (let f = 0; f < 2; f++) { const y = f * 3.2; R(0, y + 3.08, W, 0.12, '#f4d9cc');
        for (let b = 0; b < 2; b++) { const x = b * 3.5 + 1.2, closed = rng() < 0.4; R(x - 0.1, y + 0.68, 1.3, 2.0, '#f6e7df');
          if (closed) shutter(x, y + 0.75, 1.1, 1.85, '#5d7b8e', false); else { glass(x, y + 0.75, 1.1, 1.85); shutter(x - 0.55, y + 0.75, 0.52, 1.85, '#5d7b8e', true); shutter(x + 1.13, y + 0.75, 0.52, 1.85, '#5d7b8e', true); }
          if (f === 1) rail(x - 0.1, y + 0.55, 1.3, 0.85); else sill(x, y + 0.75, 1.1); } }
    });
    // 8: café: striped awning over a glass front, a name board
    tile(FACADE.CAFE, 7, 4.5, (W, H) => {
      R(0, 0, W, H, '#e8dcc6'); R(0, 0, W, 0.3, '#8b8378');
      glass(0.4, 0.3, 6.2, 2.4, '#6d7f8a', '#1e2428'); R(3.45, 0.3, 0.1, 2.4, '#3b3226');
      for (let k = 0; k < 14; k++) R(0.2 + k * 0.47, 2.75, 0.47, 0.75, k % 2 ? '#f3efe6' : '#b3332d'); for (let k = 0; k < 14; k++) { g.beginPath(); g.arc(0.2 + k * 0.47 + 0.235, 2.75, 0.235, Math.PI, 0); g.fillStyle = k % 2 ? '#f3efe6' : '#b3332d'; g.fill(); }
      R(0.2, 2.6, 6.6, 0.15, 'rgba(0,0,0,0.25)'); R(1.2, 3.65, 4.6, 0.6, '#2c2420'); text('CAFFÈ DEL PORTO', 3.5, 3.95, 0.4, '#e7c77a');
    });
    // 9: shop: sign band, display window, door
    tile(FACADE.SHOP, 7, 4.5, (W, H) => {
      R(0, 0, W, H, '#d9d4cb'); R(0, 0, W, 0.25, '#77736c'); R(0.3, 3.0, 6.4, 0.85, '#1b2f3d'); text('BOUTIQUE  ·  MODA', 3.5, 3.42, 0.48, '#f2efe6', '600');
      glass(0.4, 0.25, 4.3, 2.5, '#7f909a', '#252b30'); R(4.95, 0.25, 1.6, 2.5, '#2e3338'); glass(5.1, 0.25, 1.3, 2.35, '#6e7f88', '#20262b'); R(0.3, 2.75, 6.4, 0.12, '#bdb6aa');
    });
    // 10: hotel entrance: stone arches with glass doors
    tile(FACADE.ARCH, 7, 4.5, (W, H) => {
      R(0, 0, W, H, '#ddd2bf'); for (let y = 0.5; y < H; y += 0.5) R(0, y, W, 0.04, 'rgba(90,70,50,0.2)');
      for (let b = 0; b < 2; b++) { const x = 0.75 + b * 3.5, w = 2.0; glass(x, 0.15, w, 2.6, '#8a9aa3', '#2a3036'); g.beginPath(); g.arc(x + w / 2, 2.75, w / 2, 0, Math.PI); g.fillStyle = '#4c5d68'; g.fill(); mg.beginPath(); mg.arc(x + w / 2, 2.75, w / 2, 0, Math.PI); mg.fillStyle = '#fff'; mg.fill(); R(x + w / 2 - 0.03, 0.15, 0.06, 2.6, '#c9b98f'); }
      R(0, 4.1, W, 0.4, '#efe7da'); R(0, 4.05, W, 0.06, 'rgba(0,0,0,0.25)');
    });
    // 11: glass lobby for towers
    tile(FACADE.LOBBY, 7, 4.5, (W, H) => { glass(0, 0.1, W, 3.6, '#a8c4d2', '#2a3c47'); R(0, 3.7, W, 0.8, '#37444e'); for (let x = 0; x <= W; x += 1.75) R(x - 0.05, 0, 0.1, 3.7, '#9aa6ad'); R(2.8, 0.1, 1.4, 2.4, 'rgba(30,40,46,0.6)'); });
    // 12: flat roof: gravel and patches
    tile(FACADE.ROOF, 7, 7, (W, H) => { R(0, 0, W, H, '#6f6d68'); speckle(W, H, 1600, 0.12); for (let i = 0; i < 5; i++) R(rng() * W, rng() * H, 0.8 + rng() * 2, 0.6 + rng() * 1.5, 'rgba(40,38,36,0.25)'); });
    // 13: rusticated stone ground floor with shop windows
    tile(FACADE.RUSTIC, 7, 4.5, (W, H) => {
      R(0, 0, W, H, '#bfb19a'); for (let y = 0.45; y < H; y += 0.45) R(0, y, W, 0.06, 'rgba(60,45,30,0.35)'); for (let y = 0; y < H; y += 0.9) for (let x = (y / 0.9) % 2 ? 0.6 : 0; x < W; x += 1.2) R(x, y, 0.05, 0.45, 'rgba(60,45,30,0.3)');
      for (let b = 0; b < 2; b++) glass(0.8 + b * 3.5, 0.3, 1.9, 2.5, '#7c8b93', '#23292d'); R(0, 4.0, W, 0.5, '#d0c4ae');
    });
    // 14: blank side wall (party walls between neighbours) with a few small windows
    tile(FACADE.SIDE, 7, 6.4, (W, H) => { R(0, 0, W, H, '#e6dccb'); speckle(W, H, 700, 0.06); stains(W, H); for (let f = 0; f < 2; f++) if (rng() < 0.6) glass(2.8 + rng() * 1.2, f * 3.2 + 1.2, 0.6, 0.9); });
    // 15: terracotta roof tiles
    tile(FACADE.TILES, 7, 7, (W, H) => { R(0, 0, W, H, '#a5532f'); for (let y = 0; y < H; y += 0.35) { R(0, y, W, 0.06, 'rgba(60,20,10,0.35)'); for (let x = (y / 0.35) % 2 ? 0.12 : 0; x < W; x += 0.24) R(x, y, 0.03, 0.35, 'rgba(255,200,170,0.12)'); } speckle(W, H, 500, 0.08); });
    // glass mask into the alpha channel (glass ~0.55, everything else opaque)
    const im = g.getImageData(0, 0, S, S), mk = mg.getImageData(0, 0, S, S).data;
    for (let i = 3; i < im.data.length; i += 4) im.data[i] = mk[i - 1] > 128 ? 140 : 255;
    g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = GFX.maxAniso; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    return t;
  });
}

function makeTextures() {
  const rng = mulberry32(7), tx = {};
  const asp = pbrSet(512, (u, v) => tileFbm(u * 4, v * 4, 4, 3) * 0.25 + tileFbm(u * 128, v * 128, 128, 2) * 0.75,
    (h) => { const k = 62 + h * 44; return [k, k + 1, k + 3]; },
    (h) => 0.8 + h * 0.18, { normalStrength: 2.5 });
  tx.asphalt = asp.albedo; tx.asphaltN = asp.normal; tx.asphaltR = asp.rough;
  const gr = pbrSet(256, (u, v) => tileFbm(u * 32, v * 32, 32, 3) * 0.45 + tileFbm(u * 128, v * 128, 128, 1) * 0.55, (h) => [58 + h * 52, 92 + h * 66, 34 + h * 26], null, { normalStrength: 3 });
  tx.grass = gr.albedo; tx.grassN = gr.normal;
  const gv = pbrSet(256, (u, v) => tileFbm(u * 48, v * 48, 48, 2) * 0.7 + tileFbm(u * 128, v * 128, 128, 1) * 0.3, (h) => [150 + h * 70, 132 + h * 62, 102 + h * 50], null, { normalStrength: 8 });
  tx.gravel = gv.albedo; tx.gravelN = gv.normal;
  const sd = pbrSet(256, (u, v) => tileFbm(u * 6, v * 6, 6, 4) * 0.8 + tileFbm(u * 64, v * 64, 64, 1) * 0.2, (h) => [198 + h * 30, 166 + h * 28, 120 + h * 24], null, { normalStrength: 3 });
  tx.sand = sd.albedo; tx.sandN = sd.normal;
  tx.runoff = pbrSet(256, (u, v) => tileFbm(u * 32, v * 32, 32, 3), (h) => { const k = 92 + h * 30; return [k, k + 2, k + 6]; }, null).albedo;
  tx.kerb = canvasTex(64, 256, (g, w, h) => {
    g.fillStyle = '#c8202a'; g.fillRect(0, 0, w, h / 2); g.fillStyle = '#f1f1ee'; g.fillRect(0, h / 2, w, h / 2);
    for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(0,0,0,${rng() * 0.18})`; g.fillRect(rng() * w, rng() * h, 1 + rng() * 2, 1 + rng() * 2); }
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, h / 2 - 1, w, 2); g.fillRect(0, 0, w, 1);
  });
  tx.paintGreen = canvasTex(64, 64, (g, w, h) => noiseFill(g, w, h, '#2f7d4b', 0.12, 900, rng, 1));
  tx.checker = canvasTex(256, 32, (g) => { for (let x = 0; x < 16; x++) for (let y = 0; y < 2; y++) { g.fillStyle = (x + y) % 2 ? '#141414' : '#f4f4f4'; g.fillRect(x * 16, y * 16, 16, 16); } });
  const sponsors = [['VOLTA', '#0d47a1', '#fff'], ['KESTREL OIL', '#f6c400', '#111'], ['NOVA TEL', '#e53935', '#fff'], ['ORBIS', '#111', '#f0d58c'],
    ['ARC TYRES', '#ffdd00', '#c00'], ['ARCLIGHT', '#00897b', '#fff'], ['SKYLINE AIR', '#1e88e5', '#fff'], ['MERIDIAN BANK', '#263238', '#9ccc65'], ['HALCYON', '#5e35b1', '#fff'], ['TERRA', '#2e7d32', '#fff']];
  tx.sponsors = sponsors;
  tx.wall = canvasTex(4096, 128, (g, w, h) => {
    const bw = w / sponsors.length;
    sponsors.forEach((s, i) => {
      g.fillStyle = s[1]; g.fillRect(i * bw, 0, bw, h);
      g.fillStyle = s[2]; g.font = `800 ${h * 0.62}px "Saira Condensed", "Arial Narrow", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(s[0], i * bw + bw / 2, h / 2 + 4);
    });
    g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(0, 0, w, 4); g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, h - 6, w, 6);
    // the wall is precast concrete blocks under the sponsor wraps: a joint every 4 m (the texture spans 160 m)
    for (let x = 0; x < w; x += w / 40) { g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(x, 0, 2, h); g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(x + 2, 0, 1, h); }
  });
  // foam impact-barrier covers: white (tinted per corner), seams between modules, two straps and a cover band
  tx.foam = canvasTex(128, 128, (g, w, h) => {
    g.fillStyle = '#f4f5f6'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(0,0,0,${0.02 + rng() * 0.03})`; g.fillRect(rng() * w, rng() * h, 2, 2); }
    g.fillStyle = 'rgba(0,0,0,0.30)'; g.fillRect(0, h * 0.22, w, 5); g.fillRect(0, h * 0.72, w, 5);
    g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, h * 0.22 + 5, w, 1); g.fillRect(0, h * 0.72 + 5, w, 1);
    g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, 3, h); g.fillRect(w - 3, 0, 3, h);
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, h * 0.36, w, h * 0.28);
  });
  // steel guardrail (W-beam): bright crowns and dark grooves across its height, bolts at every post (2 m; it spans 4 m)
  tx.armco = canvasTex(128, 64, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h); [[0, '#6f757b'], [0.12, '#e3e7ea'], [0.3, '#c2c8cd'], [0.5, '#5d6369'], [0.7, '#c2c8cd'], [0.88, '#e3e7ea'], [1, '#6f757b']].forEach(([o, c]) => gr.addColorStop(o, c));
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    for (const x of [8, w / 2 + 8]) for (const y of [0.3, 0.7]) { g.fillStyle = '#4a4f54'; g.beginPath(); g.arc(x, y * h, 2.5, 0, 7); g.fill(); }
    for (let i = 0; i < 160; i++) { g.fillStyle = `rgba(110,80,50,${rng() * 0.08})`; g.fillRect(rng() * w, rng() * h, 2, 1); }
  });
  // tyre wall: left half is the conveyor-belt cover with its bolt rows, right half the tyre tops seen from above
  tx.tyrewall = canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = '#17181a'; g.fillRect(0, 0, w / 2, h);
    for (let y = 0; y < h; y += 4) { g.fillStyle = `rgba(255,255,255,${0.02 + (y % 8 ? 0 : 0.02)})`; g.fillRect(0, y, w / 2, 1); }
    for (const yy of [0.15, 0.5, 0.85]) for (let x = 6; x < w / 2; x += 16) { g.fillStyle = '#8a8d90'; g.beginPath(); g.arc(x, yy * h, 2.2, 0, 7); g.fill(); }
    g.fillStyle = '#26282b'; g.fillRect(w / 2, 0, w / 2, h);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { const x = w / 2 + 16 + c * 32, y = 16 + r * 32; g.fillStyle = '#121314'; g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill(); g.fillStyle = '#2e3033'; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill(); g.fillStyle = '#0b0b0c'; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill(); }
  });
  tx.concrete = pbrSet(128, (u, v) => tileFbm(u * 16, v * 16, 16, 3), (h) => { const k = 168 + h * 40; return [k, k, k - 4]; }, null).albedo;
  tx.fence = canvasTex(64, 64, (g, w, h) => { g.clearRect(0, 0, w, h); g.strokeStyle = 'rgba(205,210,215,0.9)'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke(); });
  // seated crowd: 16 rows of people per tile, each ~12 px wide: head, hair, shoulders, shirt, some waving flags or arms
  tx.crowd = canvasTex(1024, 256, (g, w, h) => {
    g.fillStyle = '#4a4f57'; g.fillRect(0, 0, w, h);
    const shirts = ['#e53935', '#fdd835', '#1e88e5', '#f4f4f4', '#ff7a00', '#43a047', '#8e24aa', '#f48fb1', '#202124', '#90caf9', '#ffcc80', '#c62828', '#00897b', '#5d4037'];
    const skin = ['#f1c9a5', '#e0b089', '#c68e63', '#8d5a3b', '#5b3a29'], hair = ['#2b1d14', '#5a3a1e', '#c9a063', '#1a1a1a', '#8a8a8a', '#a0522d'];
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = '#3a3e46'; g.fillRect(0, y + 13, w, 3); // seat row edge
      for (let x = 1; x < w; x += 6) {
        if (rng() < 0.06) continue;
        const sx = x + (rng() - 0.5), sh = shirts[(rng() * shirts.length) | 0];
        g.fillStyle = sh; g.beginPath(); g.ellipse(sx + 2.5, y + 11, 3, 4, 0, Math.PI, 0); g.fill(); g.fillRect(sx - 0.5, y + 10, 6, 3); // shoulders and torso
        g.fillStyle = skin[(rng() * skin.length) | 0]; g.beginPath(); g.arc(sx + 2.5, y + 5, 2.1, 0, 7); g.fill();          // head
        if (rng() < 0.7) { g.fillStyle = rng() < 0.25 ? sh : hair[(rng() * hair.length) | 0]; g.beginPath(); g.arc(sx + 2.5, y + 4.2, 2.2, Math.PI, 0); g.fill(); } // hair or cap
        if (rng() < 0.07) { g.fillStyle = shirts[(rng() * shirts.length) | 0]; g.fillRect(sx + 4, y - 3, 5, 4); g.fillStyle = '#ddd'; g.fillRect(sx + 4, y - 3, 0.6, 9); } // flag
        else if (rng() < 0.08) { g.fillStyle = sh; g.fillRect(sx + 5, y + 1, 1.2, 6); }                                       // raised arm
      }
    }
  });
  tx.windows = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#d8d2c4'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 32) {
      g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(0, y + 28, w, 4);
      for (let x = 0; x < w; x += 32) { g.fillStyle = rng() < 0.25 ? '#a9bfcd' : '#36444f'; g.fillRect(x + 7, y + 6, 18, 20); g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(x + 7, y + 6, 18, 3); }
    }
  });
  tx.glass = canvasTex(256, 64, (g, w, h) => {
    const gr2 = g.createLinearGradient(0, 0, 0, h); gr2.addColorStop(0, '#5d7f99'); gr2.addColorStop(1, '#1a2836'); g.fillStyle = gr2; g.fillRect(0, 0, w, h);
    g.fillStyle = '#c8ced4'; for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 2, h); g.fillRect(0, 0, w, 3); g.fillRect(0, h - 3, w, 3);
  });
  tx.garage = makeGarageTex();

  tx.carbon = pbrSet(64, (u, v) => { const x = Math.floor(u * 16), y = Math.floor(v * 16), tw = (x + y) % 4 < 2, fu = (u * 16) % 1, fv = (v * 16) % 1; return tw ? Math.sin(fu * Math.PI) * 0.6 : Math.sin(fv * Math.PI) * 0.6; },
    (h) => { const k = 20 + h * 24; return [k, k + 1, k + 3]; }, (h) => 0.3 + h * 0.2, { normalStrength: 1.5 });
  // tyre sidewalls per compound: u wraps around the wheel, v runs outer wall -> tread -> inner wall
  const tyreTex = (col, label) => canvasTex(2048, 256, (g, w, h) => {
    g.fillStyle = '#1b1b1b'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(255,255,255,${rng() * 0.03})`; g.fillRect(rng() * w, rng() * h, 2, 1); }
    // tread: worn slick with scuffs and rubber pick-up
    g.fillStyle = '#131313'; g.fillRect(0, h * 0.36, w, h * 0.28);
    for (let i = 0; i < 3500; i++) { g.fillStyle = `rgba(95,95,95,${rng() * 0.13})`; g.fillRect(rng() * w, h * 0.36 + rng() * h * 0.28, 6 + rng() * 22, 1); }
    for (let i = 0; i < 260; i++) { g.fillStyle = 'rgba(40,36,32,0.6)'; g.beginPath(); g.arc(rng() * w, h * 0.37 + rng() * h * 0.26, 1 + rng() * 2.5, 0, 7); g.fill(); }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [y0, flip] of [[0.1, false], [0.9, true]]) {
      // compound band near the rim and branding mid-wall
      g.fillStyle = col; g.fillRect(0, h * (flip ? y0 - 0.075 : y0 + 0.045), w, h * 0.03);
      for (let k = 0; k < 2; k++) {
        g.save(); g.translate(w * (0.25 + k * 0.5), h * (flip ? y0 - 0.18 : y0 + 0.16)); g.scale(flip ? 1 : -1, flip ? -1 : 1);
        g.fillStyle = '#ececec'; g.font = '800 34px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText('A P E X   R A C I N G', 0, 0); g.restore();
        g.save(); g.translate(w * (0.02 + k * 0.5), h * (flip ? y0 - 0.18 : y0 + 0.16)); g.scale(flip ? 1 : -1, flip ? -1 : 1);
        g.fillStyle = col; g.font = '800 34px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(label, 0, 0); g.restore();
        g.save(); g.translate(w * (0.13 + k * 0.5), h * (flip ? y0 - 0.21 : y0 + 0.19)); g.scale(flip ? 1 : -1, flip ? -1 : 1);
        g.fillStyle = '#9a9a9a'; g.font = '600 14px Arial, sans-serif'; g.fillText('305/705 R18', 0, 0); g.restore();
      }
    }
  });
  tx.tyre = { S: tyreTex('#e0262b', 'S O F T'), M: tyreTex('#f2c318', 'M E D I U M'), H: tyreTex('#f2f2f2', 'H A R D') };
  // radial blur used for spinning rims at speed
  tx.rimBlur = canvasTex(256, 256, (g, w) => {
    const c = w / 2, gr2 = g.createRadialGradient(c, c, c * 0.25, c, c, c);
    gr2.addColorStop(0, 'rgba(60,64,70,0.95)'); gr2.addColorStop(0.55, 'rgba(38,40,44,0.85)'); gr2.addColorStop(0.92, 'rgba(70,74,80,0.9)'); gr2.addColorStop(1, 'rgba(20,20,22,0.9)');
    g.fillStyle = gr2; g.beginPath(); g.arc(c, c, c, 0, 7); g.fill();
    g.fillStyle = 'rgba(150,155,160,0.9)'; g.beginPath(); g.arc(c, c, c * 0.18, 0, 7); g.fill();
  }, { clamp: true });
  tx.rimCover = canvasTex(256, 256, (g, w) => {
    const c = w / 2; g.fillStyle = '#1b1d21'; g.beginPath(); g.arc(c, c, c, 0, 7); g.fill();
    g.strokeStyle = '#2c2f35'; g.lineWidth = 14; g.beginPath(); g.arc(c, c, c * 0.82, 0, 7); g.stroke();
    g.fillStyle = '#9aa1aa'; g.beginPath(); g.arc(c, c, c * 0.16, 0, 7); g.fill();
    g.fillStyle = '#5f6670'; for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(c + Math.cos(k * 1.047) * c * 0.1, c + Math.sin(k * 1.047) * c * 0.1, 4, 0, 7); g.fill(); }
  }, { clamp: true });
  tx.spark = canvasTex(64, 64, (g) => { const gr2 = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr2.addColorStop(0, 'rgba(255,255,255,1)'); gr2.addColorStop(0.25, 'rgba(255,200,110,0.9)'); gr2.addColorStop(1, 'rgba(255,120,0,0)'); g.fillStyle = gr2; g.fillRect(0, 0, 64, 64); });
  tx.smoke = canvasTex(64, 64, (g) => { const gr2 = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr2.addColorStop(0, 'rgba(235,235,235,0.5)'); gr2.addColorStop(1, 'rgba(235,235,235,0)'); g.fillStyle = gr2; g.fillRect(0, 0, 64, 64); });
  // the car's ground shadow (the light the car keeps off the road from the sky): dark where the tyres touch, darker under
  // the floor, a soft fade round the outside. Without it the car seems to hover, most of all on phones, which have no
  // contact-shadow pass. Drawn on the 6.4 x 2.8 m plane under the car (x forward, 40 px a metre); soft edges come from
  // canvas shadows (every browser has them), the shape itself drawn off the canvas
  tx.blob = canvasTex(256, 112, (g, W, H) => {
    const M = 40, X = (x) => (x + 3.2) * M, Z = (z) => (z + 1.4) * M, off = W * 2;
    const soft = (a, blur, path) => { g.save(); g.shadowColor = `rgba(0,0,0,${a})`; g.shadowBlur = blur * M; g.shadowOffsetX = off; g.fillStyle = '#000'; g.translate(-off, 0); g.beginPath(); path(); g.fill(); g.restore(); };
    const rr = (x0, z0, x1, z1, r) => { const x = X(x0), y = Z(z0), w = (x1 - x0) * M, h = (z1 - z0) * M; g.roundRect ? g.roundRect(x, y, w, h, r * M) : g.rect(x, y, w, h); };
    soft(0.4, 0.55, () => rr(-2.6, -0.95, 2.45, 0.95, 0.5)); // all round: the sky the whole car hides
    soft(0.6, 0.22, () => rr(-2.45, -0.72, 1.95, 0.72, 0.25)); // under the floor, a few centimetres off the road
    soft(0.3, 0.15, () => rr(1.9, -0.22, 2.95, 0.22, 0.15)); // under the nose
    for (const [x, z, w] of [[1.7, 0.75, 0.28], [1.7, -0.75, 0.28], [-1.7, 0.7625, 0.375], [-1.7, -0.7625, 0.375]]) {
      soft(0.8, 0.16, () => rr(x - 0.46, z - w / 2 - 0.05, x + 0.46, z + w / 2 + 0.05, 0.14)); // the tyres sit in their own dark patch
      soft(0.9, 0.05, () => rr(x - 0.16, z - w / 2, x + 0.16, z + w / 2, 0.05)); // and the contact patch itself
    }
  }, { clamp: true });
  tx.leaf = pbrSet(128, (u, v) => tileFbm(u * 24, v * 24, 24, 3), (h) => [40 + h * 50, 70 + h * 70, 28 + h * 30], null, { normalStrength: 9 });
  // broadleaf foliage: clusters of individual leaves, lit from above (lighter tops, darker undersides), see-through between
  tx.foliage = canvasTex(512, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let c = 0; c < 46; c++) {
      const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * w * 0.36, cx = w / 2 + Math.cos(a) * r, cy = h / 2 + Math.sin(a) * r * 0.85, cr = 22 + rng() * 26;
      for (let i = 0; i < 42; i++) {
        const la = rng() * Math.PI * 2, lr = Math.sqrt(rng()) * cr, x = cx + Math.cos(la) * lr, y = cy + Math.sin(la) * lr;
        const top = (cy - y) / cr, shade = 0.62 + 0.3 * rng() + 0.22 * top - 0.12 * (r / (w * 0.36));
        const hue = rng() < 0.15 ? [96, 132, 52] : [72, 124, 46];
        g.fillStyle = `rgb(${Math.round(hue[0] * shade)},${Math.round(hue[1] * shade)},${Math.round(hue[2] * shade)})`;
        g.save(); g.translate(x, y); g.rotate(la + Math.PI / 2 + (rng() - 0.5)); g.beginPath(); g.ellipse(0, 0, 3.2 + rng() * 2.5, 7 + rng() * 5, 0, 0, 7); g.fill();
        g.fillStyle = 'rgba(255,255,230,0.10)'; g.fillRect(-0.5, -6, 1, 10); g.restore();
      }
    }
  });
  // a palm frond seen from above: a midrib and many narrow leaflets angled toward the tip, see-through between them
  tx.frond = canvasTex(512, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const mid = h / 2;
    for (let k = 0; k < 64; k++) {
      const t = 0.06 + (k / 64) * 0.9, x = t * w, len = (h * 0.47) * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (0.85 + rng() * 0.2);
      for (const sd of [-1, 1]) {
        const shade = 0.75 + rng() * 0.35, ang = 0.55 + rng() * 0.15;
        g.strokeStyle = `rgb(${Math.round(92 * shade)},${Math.round(140 * shade)},${Math.round(48 * shade)})`; g.lineWidth = 3.2 - t * 1.6;
        g.beginPath(); g.moveTo(x, mid); g.quadraticCurveTo(x + len * 0.35, mid + sd * len * 0.5, x + Math.cos(ang) * len, mid + sd * Math.sin(ang) * len); g.stroke();
      }
    }
    g.strokeStyle = '#8a7a3e'; g.lineWidth = 4; g.beginPath(); g.moveTo(0, mid); g.lineTo(w * 0.98, mid); g.stroke();
  });
  // palm trunk: rings left by old fronds
  tx.palmBark = canvasTex(64, 256, (g, w, h) => {
    g.fillStyle = '#7a6448'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 7 + rng() * 3) { g.fillStyle = 'rgba(40,28,16,0.55)'; g.fillRect(0, y, w, 2); g.fillStyle = 'rgba(200,180,140,0.18)'; g.fillRect(0, y + 2, w, 2); }
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(0,0,0,${rng() * 0.12})`; g.fillRect(rng() * w, rng() * h, 2, 1); }
  });
  tx.needles = canvasTex(256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let b2 = 0; b2 < 7; b2++) {
      const y0 = 20 + b2 * 32, sag = 10 + rng() * 10;
      g.strokeStyle = '#3a2c1e'; g.lineWidth = 2; g.beginPath(); g.moveTo(8, y0); g.quadraticCurveTo(w / 2, y0 + sag, w - 8, y0 + sag * 1.6); g.stroke();
      for (let k = 0; k < 140; k++) {
        const t = rng(), x = 8 + t * (w - 16), y = y0 + sag * (2 * t * (1 - t) * 1 + t * t * 1.6) * 1;
        const shade = 0.6 + rng() * 0.5; g.strokeStyle = `rgb(${Math.round(46 * shade)},${Math.round(82 * shade)},${Math.round(48 * shade)})`; g.lineWidth = 1.6;
        const ang = (rng() < 0.5 ? -1 : 1) * (0.5 + rng() * 0.8), len = 10 + rng() * 12;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * len * 0.4, y + Math.sin(ang) * len); g.stroke();
      }
    }
  });
  tx.grassBlades = canvasTex(256, 128, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    // fine, light blades with paler, drier tips: they blend into the verge instead of reading as dark spikes
    for (let i = 0; i < 150; i++) {
      const x = 6 + rng() * (w - 12), hh = h * (0.3 + rng() * 0.6), lean = (rng() - 0.5) * 36, wd = 1.2 + rng() * 1.8;
      const shade = 0.85 + rng() * 0.35, gr = g.createLinearGradient(0, h, 0, h - hh);
      gr.addColorStop(0, `rgb(${Math.round(84 * shade)},${Math.round(124 * shade)},${Math.round(50 * shade)})`); gr.addColorStop(1, `rgb(${Math.round(150 * shade)},${Math.round(164 * shade)},${Math.round(92 * shade)})`);
      g.fillStyle = gr;
      g.beginPath(); g.moveTo(x - wd, h); g.quadraticCurveTo(x + lean * 0.3, h - hh * 0.6, x + lean, h - hh); g.quadraticCurveTo(x + lean * 0.3 + wd * 0.4, h - hh * 0.6, x + wd, h); g.fill();
    }
  });
  tx.skid = canvasTex(64, 512, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < 40; i++) { const x = 6 + rng() * (w - 12); g.fillStyle = `rgba(255,255,255,${0.1 + rng() * 0.3})`; g.fillRect(x, 0, 1 + rng() * 3, h); }
    const fade = g.createLinearGradient(0, 0, 0, h); fade.addColorStop(0, 'rgba(0,0,0,1)'); fade.addColorStop(0.2, 'rgba(0,0,0,0)'); fade.addColorStop(0.8, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,1)');
    g.globalCompositeOperation = 'destination-out'; g.fillStyle = fade; g.fillRect(0, 0, w, h);
  });
  tx.marshal = canvasTex(64, 64, (g, w, h) => { g.fillStyle = '#f2f2ee'; g.fillRect(0, 0, w, h); g.fillStyle = '#ff6a00'; g.fillRect(0, h * 0.18, w, h * 0.14); g.fillStyle = '#2a3440'; g.fillRect(w * 0.2, h * 0.42, w * 0.6, h * 0.28); });
  tx.bark = canvasTex(64, 128, (g, w, h) => { noiseFill(g, w, h, '#4e3b2a', 0.3, 2500, rng, 1); for (let x = 0; x < w; x += 6) { g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(x + rng() * 3, 0, 1, h); } });
  for (const [k, cut] of [['grassBlades', 0.3], ['foliage', 0.32], ['needles', 0.32], ['frond', 0.4]]) tx[k] = cutoutTex(tx[k], cut);
  applyPhotoTextures(tx);
  return tx;
}

// ribbon along the track between two lateral offsets (functions of i); always faces up
function ribbon(T, from, to, opts) {
  const { y0 = 0, y1 = 0, vScale = 10, uScale = 0, include = null, cols = 2, color = null, profile = null } = opts;
  const pos = [], uv = [], col = [], idx = [], triI = []; // triI: each triangle's track index (to split it by stretch, see splitBig)
  const n = T.n, flip = from(0) < to(0);
  let s = 0, prevInc = false;
  for (let k = 0; k <= n; k++) {
    const i = k % n, inc = include ? include(i) : true;
    if (inc) {
      const a = from(i), b = to(i);
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1), lat = lerp(a, b, u), y = (profile ? profile(u) : lerp(y0, y1, u)) + roadZ(T, i, lat);
        pos.push(T.px[i] + T.nx[i] * lat, y, -(T.py[i] + T.ny[i] * lat)); uv.push(uScale ? lat / uScale : u, s / vScale);
        if (color) { const v = color(i, lat); col.push(v[0], v[1], v[2]); }
      }
      if (prevInc) {
        const r1 = pos.length / 3 - cols, r0 = r1 - cols;
        for (let c = 0; c < cols - 1; c++) { triI.push(i, i);
          if (!flip) idx.push(r0 + c, r0 + c + 1, r1 + c, r0 + c + 1, r1 + c + 1, r1 + c);
          else idx.push(r0 + c, r1 + c, r0 + c + 1, r0 + c + 1, r1 + c, r1 + c + 1);
        }
      }
    }
    prevInc = inc; s += T.ds;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  if (color) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx); g.computeVertexNormals(); g.userData.triI = triI;
  return g;
}
function wallRibbon(T, off, side, h0, h1, vScale, include = null, offTop = null) {
  const pos = [], uv = [], idx = [];
  let s = 0;
  for (let k = 0; k <= T.n; k++) {
    const i = k % T.n, o = off[i] * side, x = T.px[i] + T.nx[i] * o, y = T.py[i] + T.ny[i] * o;
    const ot = offTop ? offTop[i] * side : o, xt = T.px[i] + T.nx[i] * ot, yt = T.py[i] + T.ny[i] * ot;
    const u = (side > 0 ? s : -s) / vScale; // the right wall is seen from the other side: run its texture backwards so text reads
    pos.push(x, h0 + roadZ(T, i, o), -y, xt, h1 + roadZ(T, i, ot), -yt); uv.push(u, 0, u, 1);
    if (k && (!include || (include(i) && include((i - 1 + T.n) % T.n)))) { const b = k * 2; idx.push(b - 2, b, b - 1, b - 1, b, b + 1); }
    s += T.ds;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
// layered ground decals are pulled toward the camera instead of stacked by height
const decal = (mat, layer) => { mat.polygonOffset = true; mat.polygonOffsetFactor = -layer; mat.polygonOffsetUnits = -layer * 4; return mat; };
// break up tiling on huge surfaces by blending the map at three scales
function antiTile(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
        vec4 tA = texture2D(map, vMapUv);
        vec4 tB = texture2D(map, vMapUv * 0.137 + vec2(0.31, 0.77));
        vec4 tC = texture2D(map, vMapUv * 0.021);
        vec4 sampledDiffuseColor = mix(tA, tB, 0.45);
        sampledDiffuseColor.rgb *= 0.78 + 0.45 * tC.g;
        diffuseColor *= sampledDiffuseColor;
      #endif`);
  };
}

// crowd shader: each figure in the texture is a 6 px column; columns get their own phase and jump/wave amount
function crowdMaterial(tex) {
  const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
  m.userData.excite = { value: 0 }; m.userData.time = { value: 0 };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.excite = m.userData.excite; sh.uniforms.ctime = m.userData.time;
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
      vec2 cuv = vMapUv; float col = floor(cuv.x * 1024.0 / 6.0); float row = floor(cuv.y * 16.0);
      float ph = fract(sin(col * 12.9898 + row * 78.233) * 43758.5453);
      float bob = max(0.0, sin(ctime * (4.0 + ph * 5.0) + ph * 30.0)) * (0.15 + excite * 0.85) * step(0.35, ph);
      cuv.y -= bob * (1.0 / 256.0) * 4.0;
      vec4 sampledDiffuseColor = texture2D(map, cuv);
      diffuseColor *= sampledDiffuseColor;`);
    sh.fragmentShader = 'uniform float excite; uniform float ctime;\n' + sh.fragmentShader;
  };
  return m;
}
// stepped stand with roof on columns, its crowd facing local -z (toward the track)
function cornerStand(L, rows, white, steel, crowdMat, rng, quality) {
  const depth = 0.85, rise = 0.5, shape = new THREE.Shape(); shape.moveTo(0, 0);
  for (let r = 0; r < rows; r++) { shape.lineTo(-r * depth, (r + 1) * rise); shape.lineTo(-(r + 1) * depth, (r + 1) * rise); }
  shape.lineTo(-rows * depth, 0); shape.lineTo(0, 0);
  const sg = new THREE.ExtrudeGeometry(shape, { depth: L, bevelEnabled: false }); sg.translate(0, 0, -L / 2);
  const uv = sg.attributes.uv, p = sg.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getZ(i) / 64, p.getY(i) / (rise * 16)); // a painted fan (6 px of the 1024 px texture) about 0.4 m wide
  const g = new THREE.Group(), stand = new THREE.Mesh(sg, crowdMat); stand.rotation.y = -Math.PI / 2; stand.castShadow = stand.receiveShadow = true; g.add(stand);
  g.userData.fill = () => Crowd.addSpot(stand); // (once placed)
  const roof = new THREE.Mesh(new THREE.BoxGeometry(L * 1.02, 0.4, rows * depth + 3), white); roof.position.set(0, rows * rise + 4, -(rows * depth) / 2 - 0.5); roof.castShadow = true; g.add(roof);
  for (let k = -3; k <= 3; k++) { const c = new THREE.Mesh(new THREE.BoxGeometry(0.4, rows * rise + 4, 0.4), steel); c.position.set(k * L / 7, (rows * rise + 4) / 2, -rows * depth - 0.3); g.add(c); }
  return g;
}
// ---- pit lane, team garages, pit wall stands, release lights (layout from pitLane in sim.js) ----------
function buildPitComplex(T, P, world, add, tx, steel, white, quality) {
  const n = T.n, sm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
  const pitS = (i) => ((i - P.a + n) % n) * T.ds, inPit = (i) => pitS(i) <= P.L;
  const at = (sa, dist, h = 0) => { const i = P.idx(sa), j = (i + 1) % n, f = (sa % T.ds) / T.ds; h += roadZ(T, i, -dist); return W(T.px[i] + (T.px[j] - T.px[i]) * f - T.nx[i] * dist, T.py[i] + (T.py[j] - T.py[i]) * f - T.ny[i] * dist, h); };
  const hd = (sa) => { const i = P.idx(sa); return Math.atan2(T.ty[i], T.tx[i]); };
  const place = (obj, sa, dist, h = 0) => { obj.position.copy(at(sa, dist, h)); obj.rotation.y = hd(sa); world.add(obj); return obj; }; // local +x along the lane, +z toward the garages
  const outer = (sa) => P.path(sa) + 4 + P.mainFactor(sa) * (P.garageDist + 16 - P.path(sa) - 4);
  // road surface (asphalt) from the pit wall / entry edge out to (and into) the garages
  const road = new THREE.MeshStandardMaterial({ map: rep(tx.asphalt, 1, 1), normalMap: rep(tx.asphaltN, 1, 1), roughnessMap: rep(tx.asphaltR, 1, 1), normalScale: new THREE.Vector2(0.3, 0.3), roughness: 1, color: 0xc4c6ca });
  add(ribbon(T, (i) => -(P.path(pitS(i)) - 4), (i) => -outer(pitS(i)), { vScale: 6, uScale: 6, include: inPit }), decal(road, 4));
  // white lines: road edges on the entry/exit roads, pit wall line, fast/working lane divider (dashed), speed lines
  const paint = decal(new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.6 }), 5), yellow = decal(new THREE.MeshStandardMaterial({ color: 0xf4c20d, roughness: 0.6 }), 5);
  const line = (dist, inc, mat = paint, wdt = 0.14) => add(ribbon(T, (i) => -(dist(pitS(i)) - wdt / 2), (i) => -(dist(pitS(i)) + wdt / 2), { vScale: 4, include: inc }), mat);
  line((sa) => P.path(sa) - 3.8, (i) => inPit(i) && (pitS(i) < P.mainStart + 5 || pitS(i) > P.mainEnd - 5), paint, 0.2);
  line((sa) => P.path(sa) + 3.8, (i) => inPit(i) && (pitS(i) < P.mainStart + 5 || pitS(i) > P.mainEnd - 5), paint, 0.2);
  line(() => P.wallDist + 0.9, (i) => pitS(i) > P.mainStart && pitS(i) < P.mainEnd, paint, 0.2);
  line(() => P.lineDist, (i) => pitS(i) > P.mainStart && pitS(i) < P.mainEnd && Math.floor(pitS(i) / 3) % 2 === 0, paint, 0.16);
  line(() => P.garageDist - 0.4, (i) => pitS(i) > P.mainStart && pitS(i) < P.mainEnd, yellow, 0.18);
  const across = (sa, mat) => { const g = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 7.4).rotateX(-Math.PI / 2), mat); place(g, sa, P.path(sa), 0.03); g.material.polygonOffset = true; };
  across(P.speedLine1, paint); across(P.speedLine2, paint);
  // concrete walls along the outside of the entry/exit roads, and the inner wall that leads into the pit wall
  const conc = new THREE.MeshStandardMaterial({ map: rep(tx.concrete, 1, 1), roughness: 0.9, side: THREE.DoubleSide });
  const wallAlong = (dist, s0, s1, hgt = 1.0) => {
    const pos = [], idx = []; let k = 0;
    for (let sa = s0; sa <= s1; sa += T.ds) { const a = at(sa, dist(sa), 0), b = at(sa, dist(sa), hgt); pos.push(a.x, a.y, a.z, b.x, b.y, b.z); if (k) idx.push(k * 2 - 2, k * 2, k * 2 - 1, k * 2 - 1, k * 2, k * 2 + 1); k++; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const uv = []; for (let q = 0; q < k; q++) uv.push(q * T.ds / 4, 0, q * T.ds / 4, 1); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); add(g, conc);
  };
  wallAlong((sa) => P.path(sa) + 4.6, 20, P.mainStart + 4); wallAlong((sa) => P.path(sa) + 4.6, P.mainEnd - 4, P.L - 15);
  wallAlong((sa) => P.path(sa) - 4.4, P.mainStart * 0.5, P.mainStart + 2); wallAlong((sa) => P.path(sa) - 4.4, P.mainEnd - 2, P.mainEnd + P.exitLen * 0.5);
  // signs: pit entry, speed limit start and end
  const sign = (sa, dist, draw) => {
    const g = new THREE.Group(), pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 8).translate(0, 1.1, 0), steel); g.add(pole);
    const t = canvasTex(256, 256, draw, { clamp: true }), b = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 })); b.position.y = 2.4; b.rotation.y = -Math.PI / 2; g.add(b);
    place(g, sa, dist);
  };
  const ring = (txt, cross) => (g, w, h) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(w / 2, h / 2, w * 0.48, 0, 7); g.fill(); g.lineWidth = w * 0.09; g.strokeStyle = cross ? '#222' : '#d50000'; g.beginPath(); g.arc(w / 2, h / 2, w * 0.42, 0, 7); g.stroke(); g.fillStyle = '#111'; g.font = `800 ${w * 0.36}px "Saira Condensed", Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, h / 2 + 4); if (cross) { g.strokeStyle = '#222'; g.lineWidth = w * 0.05; g.beginPath(); g.moveTo(w * 0.22, h * 0.78); g.lineTo(w * 0.78, h * 0.22); g.stroke(); } };
  sign(P.speedLine1 - 2, P.path(P.speedLine1) + 4.4, ring('80')); sign(P.speedLine2 + 2, P.path(P.speedLine2) + 4.4, ring('80', true));
  sign(8, P.path(8) + 4.4, (g, w, h) => { g.fillStyle = '#0b3d91'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = `800 ${w * 0.4}px "Saira Condensed", Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('PIT', w / 2, h * 0.42); g.font = `700 ${w * 0.15}px Arial`; g.fillText('ENTRY →', w / 2, h * 0.78); });

  // ---- garages, at real scale: each team has two narrow bays, one per car (a 2026 car is 1.9 m wide: a bay is
  // 4.6 m, the car plus a walkway each side, and 12 m deep with a 4.2 m door), a team divider between them, and only a
  // few things inside: the car's floor outline, a tyre rack in team blankets at the back, a tool trolley, a screen and
  // strip lights. Between teams the pit building shows closed roller shutters, like the unused garages along a real lane
  const sp = P.boxSpacing, bw = 4.6, dv = 0.3, D = 12, Hd = 4.2, Hb = 9, front = P.garageDist;
  const first = P.boxS(0) - sp / 2 - 12, last = P.boxS(10) + sp / 2 + 12;
  const shutterTex = scaledTex(256, 256, 1, (q, w, h) => { q.fillStyle = '#9ca2aa'; q.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) { q.fillStyle = 'rgba(0,0,0,0.18)'; q.fillRect(0, y, w, 2); q.fillStyle = 'rgba(255,255,255,0.12)'; q.fillRect(0, y + 2, w, 1); } });
  const facade = (len) => { const t = shutterTex.clone(); t.needsUpdate = true; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(Math.max(1, Math.round(len / 5)), 1); return new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, metalness: 0.3 }); };
  const block = (s0, s1, h0, h1, shut) => { if (s1 - s0 < 0.2) return; const len = s1 - s0, m = new THREE.Mesh(new THREE.BoxGeometry(len, h1 - h0, D), shut ? [white, white, white, white, white, facade(len)] : white); m.castShadow = m.receiveShadow = true; place(m, (s0 + s1) / 2, front + D / 2, (h0 + h1) / 2); };
  let prev = first;
  const lights = [];
  const epoxy = new THREE.MeshStandardMaterial({ color: 0xb9bdc3, roughness: 0.22, metalness: 0.05 }), ceilM = new THREE.MeshStandardMaterial({ color: 0x9aa0a8, roughness: 0.8 });
  const stripM = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.2 }), chestM = new THREE.MeshStandardMaterial({ color: 0x24272d, roughness: 0.4, metalness: 0.5 });
  const drawerM = new THREE.MeshStandardMaterial({ color: 0x8b0f14, roughness: 0.35, metalness: 0.4 }), screenM = new THREE.MeshStandardMaterial({ color: 0x0b0d10, emissive: 0x2a6fb0, emissiveIntensity: 0.9 });
  const stripG = new THREE.BoxGeometry(0.2, 0.05, D - 2), chestG = new THREE.BoxGeometry(1.0, 1.0, 0.55), drawerG = new THREE.BoxGeometry(0.92, 0.07, 0.02), tyreGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.34, 18);
  TEAMS.forEach((tm, k) => {
    const c = P.boxS(k), acc = lum(tm.c2) > 0.18 ? tm.c2 : tm.c3, span = bw * 2 + dv, s0 = c - span / 2, s1 = c + span / 2;
    block(prev, s0, 0, Hb, true); prev = s1;
    block(s0, s1, Hd, Hb); // above the doors
    const g = new THREE.Group(); place(g, c, front, 0);
    const backTex = scaledTex(512, 256, 2, (q, w, h) => {
      q.fillStyle = '#1b1e24'; q.fillRect(0, 0, w, h);
      q.fillStyle = tm.c1; q.fillRect(0, h * 0.6, w, h * 0.14); q.fillStyle = acc; q.fillRect(0, h * 0.74, w, h * 0.03);
      q.fillStyle = '#fff'; q.font = `800 ${h * 0.17}px "Saira Condensed", Arial`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText(tm.name.toUpperCase(), w / 2, h * 0.32);
    });
    const backM = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.6 });
    const sideTex = scaledTex(512, 192, 1, (q, w, h) => { q.fillStyle = '#d6dade'; q.fillRect(0, 0, w, h); q.strokeStyle = 'rgba(0,0,0,0.08)'; q.lineWidth = 2; for (let x = 0; x < w; x += w / 5) { q.beginPath(); q.moveTo(x, 0); q.lineTo(x, h); q.stroke(); } q.fillStyle = tm.c1; q.fillRect(0, h * 0.42, w, h * 0.1); });
    const sideM = new THREE.MeshStandardMaterial({ map: sideTex, roughness: 0.7 }), divM = new THREE.MeshStandardMaterial({ color: tm.c1, roughness: 0.6 });
    const outlineM = decal(new THREE.MeshStandardMaterial({ map: scaledTex(128, 256, 1, (q, w, h) => { q.clearRect(0, 0, w, h); q.strokeStyle = tm.c1 === '#ffffff' ? '#777' : tm.c1; q.lineWidth = 6; q.strokeRect(4, 4, w - 8, h - 8); }), transparent: true, roughness: 0.4 }), 6);
    const blanket = new THREE.MeshStandardMaterial({ color: tm.c1, roughness: 0.9 });
    // the divider between the two bays, in team colour
    const div = new THREE.Mesh(new THREE.BoxGeometry(dv, Hd, D), divM); div.position.set(0, Hd / 2, D / 2); g.add(div);
    for (const sd of [-1, 1]) {
      const x0 = sd * (bw / 2 + dv / 2);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(bw, D).rotateX(-Math.PI / 2), epoxy); floor.position.set(x0, 0.04, D / 2); g.add(floor);
      const outline = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 5.8).rotateX(-Math.PI / 2), outlineM); outline.position.set(x0, 0.05, 4.2); g.add(outline);
      const back = new THREE.Mesh(new THREE.PlaneGeometry(bw, Hd), backM); back.position.set(x0, Hd / 2, D - 0.02); back.rotation.y = Math.PI; g.add(back);
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(D, Hd), sideM); wall.position.set(x0 + sd * bw / 2, Hd / 2, D / 2); wall.rotation.y = -sd * Math.PI / 2; g.add(wall);
      const ceil = new THREE.Mesh(new THREE.PlaneGeometry(bw, D).rotateX(Math.PI / 2), ceilM); ceil.position.set(x0, Hd, D / 2); g.add(ceil);
      for (const dx of [-1.1, 1.1]) { const st2 = new THREE.Mesh(stripG, stripM); st2.position.set(x0 + dx, Hd - 0.04, D / 2); g.add(st2); }
      if (quality >= 1) {
        for (let r = 0; r < 4; r++) for (let st = 0; st < 2; st++) { const ty = new THREE.Mesh(tyreGeo, blanket); ty.position.set(x0 - 1.3 + r * 0.86, 0.2 + st * 0.36, D - 0.9); g.add(ty); } // one set, two high
        const ch = new THREE.Mesh(chestG, chestM); ch.position.set(x0 + sd * (bw / 2 - 0.7), 0.5, D - 3.2); g.add(ch);
        for (let d = 0; d < 4; d++) { const dr = new THREE.Mesh(drawerG, drawerM); dr.position.set(x0 + sd * (bw / 2 - 0.7), 0.2 + d * 0.22, D - 3.48); g.add(dr); }
        const scr = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.75, 0.06), screenM); scr.position.set(x0, 2.5, D - 0.15); g.add(scr);
      }
    }
    // name board over the doors
    const signTex = canvasTex(1024, 160, (q, w, h) => { q.fillStyle = '#16181c'; q.fillRect(0, 0, w, h); q.fillStyle = tm.c1; q.fillRect(0, 0, w * 0.06, h); q.fillStyle = '#fff'; q.font = `800 ${h * 0.55}px "Saira Condensed", Arial`; q.textBaseline = 'middle'; q.fillText(tm.name.toUpperCase(), w * 0.1, h / 2); });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(span * 0.9, span * 0.9 * 160 / 1024), new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.4, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 0.35 })); board.position.set(0, Hd + 0.8, -0.05); board.rotation.y = Math.PI; g.add(board);
    // painted box on the working lane: outline in team colour with yellow front-wheel marks
    const boxTex = scaledTex(512, 256, 2, (q, w, h) => { q.clearRect(0, 0, w, h); q.strokeStyle = tm.c1 === '#ffffff' ? '#888' : tm.c1; q.lineWidth = 14; q.strokeRect(8, 8, w - 16, h - 16); q.fillStyle = '#f4c20d'; for (const y of [h * 0.18, h * 0.82]) { q.fillRect(w * 0.79, y - 6, w * 0.12, 12); q.fillRect(w * 0.84, y - 22, 12, 44); } q.fillStyle = 'rgba(255,255,255,0.85)'; q.font = `800 ${h * 0.3}px "Saira Condensed", Arial`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.save(); q.translate(w * 0.42, h / 2); q.fillText(tm.name.split(' ')[0].toUpperCase(), 0, 0); q.restore(); }, { clamp: true });
    const bx = new THREE.Mesh(new THREE.PlaneGeometry(7, 3.4).rotateX(-Math.PI / 2), decal(new THREE.MeshStandardMaterial({ map: boxTex, transparent: true, roughness: 0.7 }), 6)); place(bx, c, P.workDist, 0.035);
    // release light hanging over the nose of the stopped car
    const rig = new THREE.Group(), post = new THREE.Mesh(new THREE.BoxGeometry(0.15, 5, 0.15).translate(0, 2.5, 0), steel); rig.add(post);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, front - P.workDist).translate(0, 4.9, -(front - P.workDist) / 2), steel); rig.add(arm);
    const lampBox = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.6, 0.3), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 })); lampBox.position.set(0, 4.5, -(front - P.workDist)); rig.add(lampBox);
    const red = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff2020, emissiveIntensity: 0 }), green = new THREE.MeshStandardMaterial({ color: 0x003300, emissive: 0x20ff40, emissiveIntensity: 0 });
    for (const [m, y] of [[red, 4.65], [green, 4.35]]) { const l = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), m); l.position.set(-0.13, y, -(front - P.workDist)); rig.add(l); }
    place(rig, c + 3.6, front - 0.6, 0);
    // pit wall stand: desk, screens and a canopy in team colours
    const st = new THREE.Group(), tcol = new THREE.MeshStandardMaterial({ color: tm.c1, roughness: 0.5 });
    const desk = new THREE.Mesh(new THREE.BoxGeometry(5, 0.9, 1.2), tcol); desk.position.set(0, 1.5, 0.3); st.add(desk);
    const plat = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.15, 2.4), steel); plat.position.set(0, 1.05, 0.6); st.add(plat);
    for (let q2 = -1.5; q2 <= 1.5; q2 += 1) { const sc = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.55, 0.06), new THREE.MeshStandardMaterial({ color: 0x0b0d10, emissive: 0x1b3550, emissiveIntensity: 0.9 })); sc.position.set(q2, 2.3, -0.05); sc.rotation.x = -0.2; st.add(sc); }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.12, 2.6), tcol); roof.position.set(0, 3.4, 0.5); roof.castShadow = true; st.add(roof);
    for (const x of [-2.6, 2.6]) { const pp = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.4, 0.1), steel); pp.position.set(x, 2.25, 1.6); st.add(pp); }
    place(st, c, P.wallDist + 0.5, 0);
    lights.push({ red, green, s: c });
  });
  block(prev, last, 0, Hb, true);
  // upper floor (team hospitality glass) and roof over the whole pit building
  const Lb = last - first, mid = (first + last) / 2;
  const glassMat = new THREE.MeshPhysicalMaterial({ map: rep(tx.glass, Lb / 8, 1), roughness: 0.05, metalness: 0.6, clearcoat: 1 });
  const upper = new THREE.Mesh(new THREE.BoxGeometry(Lb * 0.98, 6, 15), [glassMat, glassMat, white, white, glassMat, glassMat]); upper.castShadow = true; place(upper, mid, front + 6.5, Hb + 3);
  const roofP = new THREE.Mesh(new THREE.BoxGeometry(Lb, 0.6, 15), white); roofP.castShadow = true; place(roofP, mid, front + 6, Hb + 6.3);
  return { P, lights, at, hd };
}
// the triangles of g listed in tris, as a geometry of their own holding only the corners they use
function geoSubset(g, tris) {
  const src = g.index ? g.index.array : null, nv = g.attributes.position.count, map = new Int32Array(nv).fill(-1), used = [], idx = new Array(tris.length * 3);
  let k = 0; for (const t of tris) for (let j = 0; j < 3; j++) { const v = src ? src[t * 3 + j] : t * 3 + j; let m = map[v]; if (m < 0) { m = map[v] = used.length; used.push(v); } idx[k++] = m; }
  const out = new THREE.BufferGeometry();
  for (const name in g.attributes) {
    const a = g.attributes[name], sz = a.itemSize, arr = new a.array.constructor(used.length * sz);
    for (let i = 0; i < used.length; i++) for (let c = 0; c < sz; c++) arr[i * sz + c] = a.array[used[i] * sz + c];
    out.setAttribute(name, new THREE.BufferAttribute(arr, sz, a.normalized));
  }
  out.setIndex(idx); out.computeBoundingSphere();
  return out;
}
// A big mesh is drawn whole (and again for the shadow map and the paint's reflection) wherever the camera looks: the road
// round the whole circuit, its lines and verges, the barriers, the land out to the horizon. Cut into pieces, each piece is
// culled on its own, so only what is in view is drawn. Road ribbons are cut by stretch of track; anything else by area,
// or by its own userData.splitKey (the land: tiles near the circuit, sectors far out). Same shapes, same materials.
function splitBig(world, T) {
  const list = [], multi = [], empty = [];
  world.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.userData.noSplit) return;
    const g = o.geometry, pos = g.attributes.position;
    if (!pos || !pos.count || (g.index && !g.index.count)) empty.push(o); // nothing to draw (a ribbon with no stretch included): a wasted draw call
    else if (Array.isArray(o.material)) { if (g.groups.length && o.material.every((m) => m && !m.transparent)) multi.push(o); }
    else list.push(o);
  });
  for (const o of empty) o.parent.remove(o);
  // a box with a material per face is a draw call per face: one mesh per material instead, which then batches with the rest
  for (const o of multi) {
    const g = o.geometry, byMat = new Map(), nTri = (g.index ? g.index.count : g.attributes.position.count) / 3;
    for (const gr of g.groups) { const m = o.material[gr.materialIndex]; if (!m) continue; let L = byMat.get(m); if (!L) byMat.set(m, (L = [])); for (let t = gr.start / 3; t < Math.min(nTri, (gr.start + gr.count) / 3); t++) L.push(t); }
    for (const [mat, tris] of byMat) {
      if (!tris.length) continue;
      const m = new THREE.Mesh(geoSubset(g, tris), mat);
      m.castShadow = o.castShadow; m.receiveShadow = o.receiveShadow; m.renderOrder = o.renderOrder; m.visible = o.visible;
      m.position.copy(o.position); m.quaternion.copy(o.quaternion); m.scale.copy(o.scale); m.userData = Object.assign({}, o.userData);
      o.parent.add(m); list.push(m);
    }
    o.parent.remove(o);
  }
  const N = PHONE_GFX ? 10 : 16, cell = 320; // (longer stretches on phones: fewer draws)
  for (const o of list) {
    const g = o.geometry, nTri = (g.index ? g.index.count : g.attributes.position.count) / 3;
    if (nTri < 3000 || g.groups.length > 1 || g.morphAttributes.position) continue;
    if (!g.boundingSphere) g.computeBoundingSphere();
    if (g.boundingSphere.radius < 200) continue;
    const P = g.attributes.position.array, I = g.index ? g.index.array : null, triI = g.userData.triI, keyOf = o.userData.splitKey;
    const parts = new Map();
    for (let t = 0; t < nTri; t++) {
      let key;
      if (triI && triI.length === nTri) key = Math.floor((triI[t] / T.n) * N);
      else {
        const a = I ? I[t * 3] : t * 3, b = I ? I[t * 3 + 1] : t * 3 + 1, c = I ? I[t * 3 + 2] : t * 3 + 2;
        const x = (P[a * 3] + P[b * 3] + P[c * 3]) / 3, z = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
        key = keyOf ? keyOf(x, z) : Math.floor(x / cell) + ',' + Math.floor(z / cell);
      }
      let L = parts.get(key); if (!L) parts.set(key, (L = [])); L.push(t);
    }
    if (parts.size < 2) continue;
    for (const tris of parts.values()) {
      const m = new THREE.Mesh(geoSubset(g, tris), o.material);
      m.castShadow = o.castShadow; m.receiveShadow = o.receiveShadow; m.renderOrder = o.renderOrder; m.visible = o.visible; m.name = o.name;
      m.position.copy(o.position); m.quaternion.copy(o.quaternion); m.scale.copy(o.scale);
      m.userData = Object.assign({}, o.userData); delete m.userData.splitKey;
      o.parent.add(m);
    }
    o.parent.remove(o); g.dispose();
  }
}
// The same for big instanced sets (fence posts, tyre walls, trees, grass tufts, buildings, lamps): one set used to be
// drawn whole, and again for the shadow map, wherever the camera looked. Split into cells, each cell is culled on its own;
// grass cells further than it can be seen (it has faded out by 70 m) are not drawn at all (see farCells / Crowd.lod)
function chunkInstances(world) {
  const list = [], skip = new Set([...(Crowd.list || []), GFX.marshal && GFX.marshal.mesh]);
  world.traverse((o) => { if (o.isInstancedMesh && o.count >= 48 && !skip.has(o) && !o.userData.dynamic) list.push(o); });
  const m4 = new THREE.Matrix4(), p = new THREE.Vector3(), col = new THREE.Color();
  for (const im of list) {
    const grass = im.material === GFX.grassMat, G = im.geometry;
    if (!G.boundingSphere) G.computeBoundingSphere();
    const cell = grass ? 60 : 400, cells = new Map(); // big cells: each is a draw call, and most of the saving is the shadow map's small area
    for (let i = 0; i < im.count; i++) { im.getMatrixAt(i, m4); p.setFromMatrixPosition(m4); const k = Math.floor(p.x / cell) + ',' + Math.floor(p.z / cell); let L = cells.get(k); if (!L) cells.set(k, (L = [])); L.push(i); }
    if (cells.size < 2) { im.frustumCulled = true; continue; }
    const inst = Object.entries(G.attributes).filter(([, a]) => a.isInstancedBufferAttribute);
    for (const ids of cells.values()) {
      const n = ids.length, g = new THREE.BufferGeometry();
      for (const k in G.attributes) if (!G.attributes[k].isInstancedBufferAttribute) g.setAttribute(k, G.attributes[k]);
      if (G.index) g.setIndex(G.index);
      for (const [k, a] of inst) { const sz = a.itemSize, arr = new a.array.constructor(n * sz); ids.forEach((i, j) => { for (let c = 0; c < sz; c++) arr[j * sz + c] = a.array[i * sz + c]; }); g.setAttribute(k, new THREE.InstancedBufferAttribute(arr, sz, a.normalized)); }
      const c = new THREE.InstancedMesh(g, im.material, n);
      ids.forEach((i, j) => { im.getMatrixAt(i, m4); c.setMatrixAt(j, m4); if (im.instanceColor) c.setColorAt(j, col.fromArray(im.instanceColor.array, i * 3)); });
      c.castShadow = im.castShadow; c.receiveShadow = im.receiveShadow; c.renderOrder = im.renderOrder; c.layers.mask = im.layers.mask; c.name = im.name;
      c.customDepthMaterial = im.customDepthMaterial; c.customDistanceMaterial = im.customDistanceMaterial;
      c.position.copy(im.position); c.quaternion.copy(im.quaternion); c.scale.copy(im.scale);
      c.userData = Object.assign({}, im.userData, { heavy: im.count > 150 }); // the paint's reflection skips the big sets (see setupRealism)
      c.computeBoundingSphere(); // round the cell's instances (frustum culling works for the far tree cards too)
      if (grass) { c.userData.far = 75; GFX.farCells.push(c); }
      im.parent.add(c);
    }
    im.parent.remove(im); im.dispose();
  }
}
// Static batching: every still scenery mesh that shares a material is welded into one mesh per stretch of track (24
// stretches, so each still gets culled when it is out of view). Same shapes, same materials, a fraction of the draw
// calls. Left alone: instanced meshes, anything transparent or with a custom shader, points and lines.
function staticBatch(world, T) {
  splitBig(world, T); chunkInstances(world);
  world.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(world.matrixWorld).invert(), groups = new Map(), step = 6, N = PHONE_GFX ? 14 : 24, v = new THREE.Vector3();
  const near = (x, y) => { let bi = 0, bd = Infinity; for (let i = 0; i < T.n; i += step) { const d = (T.px[i] - x) ** 2 + (T.py[i] - y) ** 2; if (d < bd) { bd = d; bi = i; } } return { i: bi, d: Math.sqrt(bd) }; };
  const meshes = [];
  world.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh) meshes.push(o); });
  for (const o of meshes) {
    const m = o.material;
    if (!m || Array.isArray(m) || m.transparent || m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile || o.userData.noBatch || !o.visible || o.morphTargetInfluences) continue;
    for (let p = o.parent; p && p !== world; p = p.parent) if (!p.visible) { o.userData.skip = true; break; }
    if (o.userData.skip) continue;
    const g = o.geometry; if (!g.attributes.position) continue;
    if (!g.boundingSphere) g.computeBoundingSphere();
    v.copy(g.boundingSphere.center).applyMatrix4(o.matrixWorld);
    const q = near(v.x, -v.z), chunk = q.d > 400 ? 'far' : Math.floor((q.i / T.n) * N);
    const key = [m.uuid, Object.keys(g.attributes).sort().join(','), !!g.index, o.castShadow, o.receiveShadow, o.renderOrder, chunk].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  let before = 0, after = 0;
  for (const list of groups.values()) {
    before += list.length;
    if (list.length < 2) { after++; continue; }
    const geos = list.map((o) => { const g = o.geometry.clone(); g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)); g.morphAttributes = {}; return g; });
    let merged = null; try { merged = mergeGeometries(geos, false); } catch (e) { merged = null; }
    geos.forEach((g) => g.dispose());
    if (!merged) { after += list.length; continue; }
    const mesh = new THREE.Mesh(merged, list[0].material); mesh.castShadow = list[0].castShadow; mesh.receiveShadow = list[0].receiveShadow; mesh.renderOrder = list[0].renderOrder;
    world.add(mesh); list.forEach((o) => o.parent && o.parent.remove(o)); after++;
  }
  GFX.batchStats = { before, after };
}
function buildWorld(T, themeKey, quality) {
  const th = THEMES[themeKey], tx = GFX.tex, world = new THREE.Group();
  const night = th.time === 'night', rng = mulberry32(hashStr(T.spec.id)), hw = T.hw, n = T.n;
  const add = (geo, mat, o = {}) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = o.rs !== false; m.castShadow = !!o.cs; world.add(m); return m; };
  const desert = themeKey === 'desert', street = themeKey === 'street';
  // animated crowd: the texture's people bob and wave (two frames offset per column), more when cars pass
  Crowd.spots = []; Crowd.list = []; GFX.farCells = []; GFX.treeLod = null;
  const crowdMat = crowdMaterial(tx.crowd);
  GFX.crowdMat = crowdMat;
  const groundAlb = desert ? tx.sand : tx.grass, groundN = desert ? tx.sandN : tx.grassN;
  const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), s1 = new THREE.Vector3(1, 1, 1), p4 = new THREE.Vector3(), cc = new THREE.Color(), UP = new THREE.Vector3(0, 1, 0);
  const keepOut = []; // footprints (x, y, radius) other scenery must keep clear of: corner stands and the like

  // ---- terrain: the land follows the road's hills near the circuit, a flat infield beyond, rolling hills far out ----
  const b = T.bounds, cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const R0 = Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / 2 + 380;
  const NZ = makeNoise(hashStr(T.spec.id) ^ 77);
  const size = R0 * 2 + 9000;
  const hillAmp = { forest: 260, parkland: 120, airfield: 60, street: 220, tropical: 200, island: 0, desert: 90, prairie: 70 }[themeKey];
  const natural = (x, z) => {
    const d = Math.hypot(x - cx, z + cy), k = clamp((d - R0) / 900, 0, 1), ks = k * k * (3 - 2 * k);
    let h = -0.15 + ks * hillAmp * (NZ.fbm(x / 1400, z / 1400, 5) * 1.6 - 0.25);
    if (th.water) h = d > R0 - 150 ? -2 - clamp((d - R0 + 150) / 300, 0, 1) * 10 : -0.15;
    return Math.max(h, th.water ? -14 : -0.15);
  };
  // a grid that is fine round the circuit (8 m; 16 m on Smooth, 20 m on Lite) and coarse far out: one mesh, no seams
  const sp = (PHONE_GFX ? [20, 16, 12, 8] : [20, 16, 8, 8])[quality], pad = 260; // Lite keeps about the old grid's size (memory); the road itself is its own mesh
  const axis = (lo, hi, c) => { const L0 = c - size / 2, L1 = c + size / 2, Ni = clamp(Math.round((hi - lo) / sp), 40, 320), No = quality >= 2 ? 30 : 16, a = [];
    for (let k = 0; k < No; k++) a.push(L0 + ((lo - L0) * k) / No); for (let k = 0; k <= Ni; k++) a.push(lo + ((hi - lo) * k) / Ni); for (let k = 1; k <= No; k++) a.push(hi + ((L1 - hi) * k) / No); return a; };
  const xs = axis(b.minX - pad, b.maxX + pad, cx), zs = axis(-b.maxY - pad, -b.minY + pad, -cy), Nx = xs.length, Nz = zs.length;
  const TH = new Float32Array(Nx * Nz);
  {
    // the road's height spread onto the grid round it (banking included), weighted by nearness, then blended into the
    // natural ground over ~150 m; just below the road's own height where the verges lie on top of it
    const hs = new Float32Array(Nx * Nz), ws = new Float32Array(Nx * Nz), dm = new Float32Array(Nx * Nz).fill(1e9), R = 220, zn = new Float32Array(Nx * Nz);
    const find = (arr, v) => { let lo = 0, hi = arr.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; };
    if (T.hasElev) for (let i = 0; i < n; i += 2) {
      const x0 = T.px[i], z0 = -T.py[i], wl = Math.max(T.wallL[i], T.wallR[i]) + 2;
      for (let a = find(xs, x0 - R); a < Nx && xs[a] <= x0 + R; a++) for (let c = find(zs, z0 - R); c < Nz && zs[c] <= z0 + R; c++) {
        const dx = xs[a] - x0, dz = zs[c] - z0, d2 = dx * dx + dz * dz; if (d2 > R * R) continue;
        const lat = clamp(dx * T.nx[i] - dz * T.ny[i], -wl, wl), w = 1 / ((d2 + 16) * Math.sqrt(d2 + 16)), k = a * Nz + c;
        const rz = roadZ(T, i, lat); hs[k] += w * rz; ws[k] += w; if (d2 < dm[k]) { dm[k] = d2; zn[k] = rz; } // zn: the road right beside this point
      }
    }
    const wallMax = Math.max(...T.wallL, ...T.wallR);
    for (let a = 0; a < Nx; a++) for (let c = 0; c < Nz; c++) {
      const k = a * Nz + c, nat = natural(xs[a], zs[c]);
      if (ws[k] > 0) {
        const d = Math.sqrt(dm[k]), bl = 1 - smoothstep(wallMax + 4, wallMax + 160, d); TH[k] = (hs[k] / ws[k] - 0.15) * bl + nat * (1 - bl);
        // never above the road beside it (in a dip the average of the road round about is higher than the road itself)
        if (d < wallMax + 6) TH[k] = Math.min(TH[k], zn[k] - 0.15 - 0.6 * (1 - smoothstep(wallMax - 2, wallMax + 6, d)));
      } else TH[k] = nat;
    }
  }
  // ground height at a sim (x, y) point, matching the terrain mesh (bilinear between grid points)
  const hAt = (sx, sy) => {
    const x = sx, z = -sy; let a = 0, c = 0;
    { let lo = 0, hi = Nx - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (xs[m] <= x) lo = m; else hi = m - 1; } a = lo; }
    { let lo = 0, hi = Nz - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (zs[m] <= z) lo = m; else hi = m - 1; } c = lo; }
    const u = clamp((x - xs[a]) / (xs[a + 1] - xs[a]), 0, 1), v = clamp((z - zs[c]) / (zs[c + 1] - zs[c]), 0, 1);
    const h00 = TH[a * Nz + c], h10 = TH[(a + 1) * Nz + c], h01 = TH[a * Nz + c + 1], h11 = TH[(a + 1) * Nz + c + 1];
    return (h00 * (1 - u) + h10 * u) * (1 - v) + (h01 * (1 - u) + h11 * u) * v;
  };
  GFX.groundAt = hAt;
  const tpos = new Float32Array(Nx * Nz * 3), tcol = [], tuvA = new Float32Array(Nx * Nz * 2), tidx = [];
  const groundC = new THREE.Color(th.ground), forestC = new THREE.Color(th.hills), rockC = new THREE.Color('#8b8478');
  const dryC = new THREE.Color(desert ? '#c9a46c' : street ? '#77706a' : '#8f8a4e'), lushC = new THREE.Color(desert ? '#a88a5c' : street ? '#5c5a55' : '#3f6a2b');
  for (let a = 0; a < Nx; a++) for (let c = 0; c < Nz; c++) {
    const k = a * Nz + c, x = xs[a], z = zs[c], h = TH[k], d = Math.hypot(x - cx, z + cy);
    tpos.set([x, h, z], k * 3); tuvA.set([x / 9, z / 9], k * 2);
    const kk = clamp((d - R0) / 900, 0, 1), ks = kk * kk * (3 - 2 * kk);
    const f = NZ.fbm(x / 300, z / 300, 3), f2 = NZ.fbm(x / 700 + 13, z / 700 - 7, 2);
    const col = groundC.clone().lerp(forestC, clamp(ks * 1.2 * (0.5 + f), 0, 0.9)).lerp(rockC, clamp((h - 160) / 140, 0, 0.6));
    if (!th.water || d < R0 - 150) col.lerp(dryC, clamp((f2 - 0.5) * 1.6, 0, 0.32)).lerp(lushC, clamp((0.45 - f2) * 1.4, 0, 0.22)); // drier and lusher patches
    col.multiplyScalar(0.82 + f * 0.36); tcol.push(col.r, col.g, col.b);
    if (a < Nx - 1 && c < Nz - 1) { const k1 = k + Nz; tidx.push(k, k + 1, k1, k + 1, k1 + 1, k1); }
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.BufferAttribute(tpos, 3)); tg.setAttribute('uv', new THREE.BufferAttribute(tuvA, 2)); tg.setAttribute('color', new THREE.Float32BufferAttribute(tcol, 3));
  tg.setIndex(tidx); tg.computeVertexNormals();
  const groundMat = new THREE.MeshStandardMaterial({ map: groundAlb, normalMap: groundN, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 0.95, vertexColors: true });
  antiTile(groundMat);
  // phones: the ground fills much of the screen and reads four pictures for every pixel, each up to 16 times at the full
  // sharpness setting. Grass seen from a few metres up looks the same at 4
  if (PHONE_GFX) for (const t of [groundAlb, groundN]) { t.userData.maxAniso = 4; if (t.anisotropy > 4) { t.anisotropy = 4; t.needsUpdate = true; } }
  // cut into 400 m tiles round the circuit and 8 slices of the far land (see splitBig): what's behind the camera isn't drawn
  // (800 m on phones: half the draws). Drawn after everything that stands or lies on it, so what is hidden is never shaded
  const tile = PHONE_GFX ? 800 : 400, land = add(tg, groundMat); land.renderOrder = 5;
  land.userData.splitKey = (x, z) => (Math.abs(x - cx) < R0 && Math.abs(z + cy) < R0 ? Math.floor(x / tile) + ',' + Math.floor(z / tile) : 'far' + Math.floor((Math.atan2(z + cy, x - cx) / (Math.PI * 2) + 0.5) * 8) % 8);
  if (th.water) {
    const water = add(new THREE.PlaneGeometry(size * 2, size * 2), new THREE.MeshPhysicalMaterial({ color: 0x174256, roughness: 0.05, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04 }), { rs: false });
    water.rotation.x = -Math.PI / 2; water.position.set(cx, -1.0, -cy);
  }

  // ---- track surfaces ----
  const asphaltMat = decal(new THREE.MeshStandardMaterial({ map: tx.asphalt, normalMap: tx.asphaltN, roughnessMap: tx.asphaltR, normalScale: new THREE.Vector2(0.35, 0.35), roughness: 1, vertexColors: true }), 3);
  tx.asphalt.repeat.set(hw * 2 / 3.5, 1); tx.asphaltN.repeat.set(hw * 2 / 3.5, 1); tx.asphaltR.repeat.set(hw * 2 / 3.5, 1);
  add(ribbon(T, () => hw, () => -hw, {
    vScale: 3.5, cols: 17, color: (i, lat) => {
      const o = T.lineO[i], rub = Math.exp(-(((lat - o) / 1.5) ** 2)), marbles = Math.exp(-(((Math.abs(lat - o) - 4.2) / 0.8) ** 2)) * 0.5;
      const v = 1 - 0.34 * rub + 0.1 * marbles - 0.05 * Math.sin(i * 0.13 + lat) ** 2;
      return [v, v, v * 1.01];
    },
  }), asphaltMat);
  const lineMat = decal(new THREE.MeshStandardMaterial({ color: 0xeeeee8, roughness: 0.6 }), 4);
  add(ribbon(T, () => hw - 0.02, () => hw - 0.22, { vScale: 4 }), lineMat);
  add(ribbon(T, () => -hw + 0.22, () => -hw + 0.02, { vScale: 4 }), lineMat);
  const grassVerge = T.spec.runoff === 'grass';
  const vergeMat = decal(new THREE.MeshStandardMaterial({ map: rep(grassVerge ? groundAlb : tx.runoff, 1, 1), normalMap: grassVerge ? groundN : null, roughness: 0.95, vertexColors: true, color: grassVerge ? new THREE.Color(th.ground).lerp(new THREE.Color('#ffffff'), 0.5) : 0xb4b8be }), 1);
  const mow = (i) => { const v = grassVerge ? (Math.floor((i * T.ds) / 12) % 2 ? 1.0 : 0.84) : 1; return [v, v, v]; };
  // behind the barrier the grass is worn into a path (marshals, photographers): browner and paler there
  const worn = (wall) => (i, lat) => { const m = mow(i), k = clamp((Math.abs(lat) - wall[i] + 0.3) / 1.2, 0, 1) * (grassVerge ? 1 : 0); return [m[0] * (1 + 0.25 * k), m[1] * (1 + 0.05 * k), m[2] * (1 - 0.1 * k)]; };
  add(ribbon(T, () => hw, (i) => T.wallL[i] + 2, { vScale: 3, uScale: 3, cols: 5, color: worn(T.wallL) }), vergeMat);
  add(ribbon(T, (i) => -T.wallR[i] - 2, () => -hw, { vScale: 3, uScale: 3, cols: 5, color: worn(T.wallR) }), vergeMat);
  if (T.spec.runoff === 'tarmac') {
    const gm = decal(new THREE.MeshStandardMaterial({ map: tx.paintGreen, roughness: 0.7 }), 2);
    add(ribbon(T, () => hw + 1.4, () => hw + 3.4, { vScale: 4, include: (i) => T.kerb[i] && T.wallL[i] > hw + 4 }), gm);
    add(ribbon(T, () => -hw - 3.4, () => -hw - 1.4, { vScale: 4, include: (i) => T.kerb[i] && T.wallR[i] > hw + 4 }), gm);
  }
  const gravMat = decal(new THREE.MeshStandardMaterial({ map: tx.gravel, normalMap: tx.gravelN, roughness: 1 }), 2);
  add(ribbon(T, () => hw + 1.5, (i) => Math.max(hw + 1.7, T.wallL[i] - 1), { vScale: 5, uScale: 5, include: (i) => T.gravelL[i] }), gravMat);
  add(ribbon(T, (i) => -Math.max(hw + 1.7, T.wallR[i] - 1), () => -hw - 1.5, { vScale: 5, uScale: 5, include: (i) => T.gravelR[i] }), gravMat);
  // 3D kerbs: flat painted section rising to a rounded outer lip
  const kerbMat = decal(new THREE.MeshStandardMaterial({ map: tx.kerb, roughness: 0.5 }), 4);
  const kprof = (u) => (u < 0.7 ? u * 0.04 : 0.028 + Math.sin(((u - 0.7) / 0.3) * Math.PI) * 0.035);
  add(ribbon(T, () => hw - 0.15, () => hw + 1.35, { vScale: 2, cols: 8, include: (i) => T.kerb[i], profile: kprof }), kerbMat);
  add(ribbon(T, () => -hw + 0.15, () => -hw - 1.35, { vScale: 2, cols: 8, include: (i) => T.kerb[i], profile: kprof }), kerbMat);

  // ---- barriers: advertising wall, concrete backing, cap, catch fence ----
  const wallMat = new THREE.MeshStandardMaterial({ map: rep(tx.wall, 1, 1), roughness: 0.55, side: THREE.DoubleSide });
  const concMat = new THREE.MeshStandardMaterial({ map: rep(tx.concrete, 1, 1), roughness: 0.9, side: THREE.DoubleSide });
  const capMat = new THREE.MeshStandardMaterial({ color: 0x9a9da2, roughness: 0.8, side: THREE.DoubleSide });
  // pit lane: the right-hand barrier opens where the pit entry and exit roads cross it
  const PL = pitLane(T), pitS = (i) => ((i - PL.a + n) % n) * T.ds;
  // keep trees, grass, posts and buildings out of the pit lane and the pit building
  const pitArea = (x, y) => {
    const q = trackDistance(T, x, y, -1, 0, 2); if (q.i < 0) return false;
    // and out of the main grandstand
    const ms = GFX.mainStand;
    if (ms) { let d = q.i - ms.mid; if (d > n / 2) d -= n; if (d < -n / 2) d += n; const lt = (x - T.px[q.i]) * T.nx[q.i] + (y - T.py[q.i]) * T.ny[q.i]; if (Math.abs(d) * T.ds < ms.L / 2 + 8 && lt > 0 && lt < ms.lat + 14) return true; }
    const sa = pitS(q.i); if (sa > PL.L + 15 && sa < T.length - 15) return false;
    const lat = (x - T.px[q.i]) * T.nx[q.i] + (y - T.py[q.i]) * T.ny[q.i]; if (lat > -T.hw + 1) return false;
    return -lat < PL.path(Math.min(sa, PL.L)) + 9 + PL.mainFactor(Math.min(sa, PL.L)) * 34;
  };
  const keepWall = (side) => (i) => side > 0 || (() => { const sa = pitS(i); return sa > PL.L + 4 || (sa > PL.mainStart - 2 && sa < PL.mainEnd + 2); })();
  // impact barriers at the big stops, on the outside of the corner: foam blocks (two rows) or a belted tyre wall. The
  // barrier line where cars stop (the physics) is their front face, so the wall, its backing and the fence step back
  // behind them; elsewhere everything stands on the barrier line as before
  const zone = [new Float32Array(n), new Float32Array(n)], zkind = [new Int8Array(n), new Int8Array(n)], zcol = [new Int16Array(n), new Int16Array(n)];
  T.brakeZones.forEach((apex, bz) => {
    const side = T.kapW[apex] > 0 ? -1 : 1, si = side > 0 ? 0 : 1, kind = bz % 3 === 2 ? 2 : 1, j0 = kind === 2 ? -12 : -25, j1 = kind === 2 ? 40 : 60;
    for (let j = j0; j <= j1; j++) {
      const i = (apex + j + n) % n; if (!keepWall(side)(i)) continue;
      const w = Math.min(1, (j - j0) / 3, (j1 - j) / 3);
      if (w > zone[si][i]) { zone[si][i] = w; zkind[si][i] = kind; zcol[si][i] = bz; }
    }
  });
  const ZD = [0, 1.9, 1.5]; // how far the wall steps back: two rows of foam blocks, or a tyre wall
  const offV = [T.wallL, T.wallR].map((off, si) => Array.from(off, (v, i) => v + zone[si][i] * ZD[zkind[si][i]]));
  // older, faster circuits in the woods: steel guardrail instead of the sponsor wall, away from the pit straight
  const armcoTrack = themeKey === 'forest';
  const armcoAt = (si) => (i) => armcoTrack && !zone[si][i] && pitS(i) > PL.L + 60 && pitS(i) < T.length - 120;
  for (const [off, side] of [[T.wallL, 1], [T.wallR, -1]]) {
    const si = side > 0 ? 0 : 1, inc = keepWall(side), ov = offV[si], arm = armcoAt(si);
    add(wallRibbon(T, ov, side, -0.2, 1.05, 160, (i) => inc(i) && !arm(i)), wallMat, { cs: quality >= 3 });
    add(wallRibbon(T, ov.map((v) => v + 0.35), side, -0.2, 1.05, 12, (i) => inc(i) && !arm(i)), concMat);
    // the cap: a small chamfer on the track side, then flat
    const capPos = [], capIdx = [];
    for (let k = 0; k <= n; k++) {
      const i = k % n;
      for (const [o2, hh] of [[ov[i], 0.97], [ov[i] + 0.07, 1.05], [ov[i] + 0.35, 1.05]]) { const o = o2 * side; capPos.push(T.px[i] + T.nx[i] * o, hh + roadZ(T, i, o), -(T.py[i] + T.ny[i] * o)); }
      if (k && inc(i) && inc((i - 1 + n) % n) && !arm(i) && !arm((i - 1 + n) % n)) { const b = k * 3, a0 = b - 3; for (const c of [0, 1]) { if (side > 0) capIdx.push(a0 + c, b + c, a0 + c + 1, a0 + c + 1, b + c, b + c + 1); else capIdx.push(a0 + c, a0 + c + 1, b + c, a0 + c + 1, b + c + 1, b + c); } }
    }
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3)); cg.setIndex(capIdx); cg.computeVertexNormals();
    add(cg, capMat);
  }
  if (quality >= 1) {
    const fenceMat = new THREE.MeshStandardMaterial({ map: rep(tx.fence, 1, 1), alphaTest: 0.25, alphaToCoverage: true, // soft mesh edges with multisampling (less shimmer)
    side: THREE.DoubleSide, roughness: 0.4, metalness: 0.8 });
    // posts with an arm at the top leaning toward the track, which carries the angled top section of the fence
    const pn = PHONE_GFX ? 4 : 6, open = PHONE_GFX; // phones: four sides and no end caps (smooth shading keeps them round; nearly a thousand are in view)
    const postGeo = mergeGeos([new THREE.CylinderGeometry(0.05, 0.06, 3.6, pn, 1, open).translate(0, 2.85, 0), new THREE.CylinderGeometry(0.04, 0.045, 1.15, open ? 4 : 5, 1, open).translate(0, 0.575, 0).rotateZ(-0.66).translate(0, 4.62, 0)]);
    const posts = new THREE.InstancedMesh(postGeo, new THREE.MeshStandardMaterial({ color: 0x6d7278, metalness: 0.8, roughness: 0.4 }), Math.ceil(n / 2) * 2 + 8);
    let pk = 0;
    for (const [off, side] of [[T.wallL, 1], [T.wallR, -1]]) {
      const si = side > 0 ? 0 : 1, fo = offV[si].map((v) => v + 0.18), keep = keepWall(side);
      const main = wallRibbon(T, fo, side, 1.05, 4.6, 1.1, keep), muv = main.attributes.uv; for (let i = 0; i < muv.count; i++) muv.setY(i, muv.getY(i) * 3.2);
      add(main, fenceMat, { rs: false });
      const fg = wallRibbon(T, fo, side, 4.6, 5.45, 1.1, keep, fo.map((v) => v - 0.62)); // the top leans in
      const uv = fg.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * 0.75);
      add(fg, fenceMat, { rs: false });
      for (let i = 0; i < n; i += 2) {
        if (!keep(i)) continue; const o = fo[i] * side;
        q4.setFromAxisAngle(UP, Math.atan2(-side * T.ny[i], -side * T.nx[i])); p4.set(T.px[i] + T.nx[i] * o, roadZ(T, i, o), -(T.py[i] + T.ny[i] * o)); m4.compose(p4, q4, s1); posts.setMatrixAt(pk++, m4);
      }
    }
    posts.count = pk; world.add(posts);
  }
  // steel guardrail: two W-beam rails on posts
  if (armcoTrack) {
    const railMat = new THREE.MeshStandardMaterial({ map: tx.armco, color: 0xc9ced3, metalness: 0.75, roughness: 0.38, side: THREE.DoubleSide });
    const rposts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.1, 1.0, 0.16).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ color: 0x8a8f95, metalness: 0.7, roughness: 0.5 }), n + 8);
    let rk = 0; const rails = [];
    for (const [off, side] of [[T.wallL, 1], [T.wallR, -1]]) {
      const si = side > 0 ? 0 : 1, arm = armcoAt(si), inc = (i) => keepWall(side)(i) && arm(i);
      rails.push(wallRibbon(T, off, side, 0.42, 0.74, 4, inc), wallRibbon(T, off, side, 0.78, 1.1, 4, inc));
      for (let i = 0; i < n && rk < n + 8; i += 2) { if (!inc(i)) continue; const o = (off[i] + 0.16) * side; /* a post every 4 m (and never more than there is room for) */ q4.setFromAxisAngle(UP, Math.atan2(T.ty[i], T.tx[i])); p4.set(T.px[i] + T.nx[i] * o, roadZ(T, i, o), -(T.py[i] + T.ny[i] * o)); m4.compose(p4, q4, s1); rposts.setMatrixAt(rk++, m4); }
    }
    rposts.count = Math.min(rk, n + 8); world.add(rposts);
    // all four rails as one piece (one draw call for the lap, not one per stretch)
    const rm = add(mergeGeometries(rails, false), railMat, { cs: quality >= 2 }); rm.userData.noBatch = true; rails.forEach((g) => g.dispose());
  }
  // foam blocks (rounded, in cover wraps, one colour per corner) and belted tyre walls, in the space the wall stepped back
  {
    const lowPoly = quality <= 1, rows = quality === 0 ? 1 : 2;
    const prof = new THREE.Shape(), rr = lowPoly ? 0.1 : 0.14, D = 0.86, Hh = 1.0;
    prof.moveTo(-D / 2 + rr, 0); prof.lineTo(D / 2 - rr, 0); prof.quadraticCurveTo(D / 2, 0, D / 2, rr); prof.lineTo(D / 2, Hh - rr); prof.quadraticCurveTo(D / 2, Hh, D / 2 - rr, Hh);
    prof.lineTo(-D / 2 + rr, Hh); prof.quadraticCurveTo(-D / 2, Hh, -D / 2, Hh - rr); prof.lineTo(-D / 2, rr); prof.quadraticCurveTo(-D / 2, 0, -D / 2 + rr, 0);
    const fg = new THREE.ExtrudeGeometry(prof, { depth: 1.9, bevelEnabled: false, curveSegments: lowPoly ? 1 : 3 }); fg.translate(0, 0, -0.95);
    { const p = fg.attributes.position, uv = fg.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getZ(i) / 1.9 + 0.5, p.getY(i) / Hh); }
    fg.rotateY(Math.PI / 2); // length along local x (the track direction), depth along z
    const palette = ['#1f5fbf', '#d23b2f', '#e9ecef', '#1f5fbf', '#f2b705', '#2a2d33'];
    const foamN = 2200, tyreN = 900;
    const foam = new THREE.InstancedMesh(fg, new THREE.MeshStandardMaterial({ map: tx.foam, roughness: 0.75 }), foamN);
    const tw = new THREE.BoxGeometry(2.0, 1.15, 1.4).translate(0, 0.575, 0);
    { const uv = tw.attributes.uv, nr = tw.attributes.normal; for (let i = 0; i < uv.count; i++) { const top = nr.getY(i) > 0.5; uv.setXY(i, top ? 0.5 + uv.getX(i) * 0.5 : uv.getX(i) * 0.5, uv.getY(i)); } }
    const tyreWall = new THREE.InstancedMesh(tw, new THREE.MeshStandardMaterial({ map: tx.tyrewall, roughness: 0.9 }), tyreN);
    let fk = 0, yk = 0;
    for (const [off, side] of [[T.wallL, 1], [T.wallR, -1]]) {
      const si = side > 0 ? 0 : 1;
      for (let i = 0; i < n; i++) {
        if (zone[si][i] < 0.99) continue;
        q4.setFromAxisAngle(UP, Math.atan2(T.ty[i], T.tx[i]));
        if (zkind[si][i] === 1) {
          cc.set(palette[zcol[si][i] % palette.length]);
          for (let r = 0; r < rows && fk < foamN; r++) { const o = (off[i] + 0.46 + r * 0.92) * side; p4.set(T.px[i] + T.nx[i] * o, roadZ(T, i, o), -(T.py[i] + T.ny[i] * o)); m4.compose(p4, q4, s1); foam.setMatrixAt(fk, m4); foam.setColorAt(fk++, cc); }
        } else if (yk < tyreN) { const o = (off[i] + 0.72) * side; p4.set(T.px[i] + T.nx[i] * o, roadZ(T, i, o), -(T.py[i] + T.ny[i] * o)); m4.compose(p4, q4, s1); tyreWall.setMatrixAt(yk++, m4); }
      }
    }
    foam.count = fk; tyreWall.count = yk; foam.castShadow = foam.receiveShadow = true; tyreWall.castShadow = tyreWall.receiveShadow = true;
    if (fk) world.add(foam); if (yk) world.add(tyreWall);
    GFX.barriers = { foam: fk, tyres: yk, armco: armcoTrack };
  }

  // ---- start line, grid boxes, lights gantry ----
  const lineMesh = add(new THREE.PlaneGeometry(1.0, hw * 2), decal(new THREE.MeshStandardMaterial({ map: tx.checker, roughness: 0.7 }), 5));
  lineMesh.rotation.x = -Math.PI / 2; lineMesh.rotation.z = Math.atan2(T.ty[0], T.tx[0]); lineMesh.position.copy(W(T.px[0], T.py[0], 0));
  const slotMat = decal(new THREE.MeshStandardMaterial({ color: 0xe8e8e6, roughness: 0.6 }), 5);
  for (let k = 0; k < 22; k++) {
    const back = 12 + k * 8, i0 = Math.round((T.length - back) / T.ds) % n, lat = (k % 2 === 0 ? 1 : -1) * Math.min(2.8, hw - 1.5), i1 = (i0 + 1) % n, hd = Math.atan2(T.ty[i1], T.tx[i1]);
    for (const [w, d, dx, dl] of [[0.15, 2.2, 2.7, 0], [0.9, 0.15, 2.3, 1.05], [0.9, 0.15, 2.3, -1.05]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), slotMat); m.rotation.x = -Math.PI / 2; m.rotation.z = hd; m.receiveShadow = true;
      m.position.copy(W(T.px[i1] + T.nx[i1] * (lat + dl) + T.tx[i1] * dx, T.py[i1] + T.ny[i1] * (lat + dl) + T.ty[i1] * dx, 0)); world.add(m);
    }
  }
  const steel = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.45, metalness: 0.8 });
  const white = new THREE.MeshStandardMaterial({ color: 0xe4e7ea, roughness: 0.55 });
  const gantry = new THREE.Group(), gw = Math.max(T.wallL[0], T.wallR[0]) + 1;
  const beam = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.4, gw * 2), white); beam.position.y = 7.6; beam.castShadow = true; gantry.add(beam);
  for (const s of [1, -1]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.8, 8.3, 0.8), white); post.position.set(0, 4.15, s * gw); post.castShadow = true; gantry.add(post); }
  const lightMats = [];
  for (let k = 0; k < 5; k++) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.7, 0.75), new THREE.MeshStandardMaterial({ color: 0x0b0b0b, roughness: 0.4 }));
    const z = (k - 2) * 1.0; pod.position.set(-0.65, 6.5, z); gantry.add(pod);
    const mat = new THREE.MeshStandardMaterial({ color: 0x1a0000, emissive: 0xff1010, emissiveIntensity: 0, roughness: 0.25 });
    for (const yy of [6.9, 6.25]) { const bulb = new THREE.Mesh(new THREE.CircleGeometry(0.2, 24), mat); bulb.position.set(-0.88, yy, z); bulb.rotation.y = -Math.PI / 2; gantry.add(bulb); }
    lightMats.push(mat);
  }
  const ig = Math.round(14 / T.ds);
  gantry.position.copy(W(T.px[ig], T.py[ig], 0)); gantry.rotation.y = Math.atan2(T.ty[ig], T.tx[ig]); world.add(gantry);

  // ---- pit lane, garages, pit wall ----
  GFX.pit = buildPitComplex(T, PL, world, add, tx, steel, white, quality);
  // ---- pit complex and main grandstand along the start straight ----
  GFX.mainStand = null; GFX.bigScreen = null;
  // the straight through the line; where the line sits in a kink, the nearest proper straight to it
  const straightAt = (i0) => { let a = i0, b = i0; while (a > i0 - n / 3 && Math.abs(T.kapW[(a - 1 + n) % n]) < 1 / 1500) a--; while (b < i0 + n / 3 && Math.abs(T.kapW[(b + 1) % n]) < 1 / 1500) b++; return [a + 8, b - 8]; };
  let [iA, iB] = straightAt(0);
  for (let d = 1; iB - iA <= 40 && d < Math.round(400 / T.ds); d++) for (const j of [d, -d]) { const [a, b] = straightAt(j); if (b - a > 40 && iB - iA <= 40) [iA, iB] = [a, b]; }
  if (iB - iA > 40) {
    const L = Math.min((iB - iA) * T.ds, 360), mid = (Math.round((iA + iB) / 2) + n) % n, hd = Math.atan2(T.ty[mid], T.tx[mid]);
    const place = (obj, lat, h) => { obj.position.copy(W(T.px[mid] + T.nx[mid] * lat, T.py[mid] + T.ny[mid] * lat, h + roadZ(T, mid, lat))); obj.rotation.y = hd; world.add(obj); return obj; };
    const near = (i) => { let d = i - mid; if (d > n / 2) d -= n; if (d < -n / 2) d += n; return Math.abs(d) * T.ds < L / 2 + 30; };
    const wr = T.wallR[mid];
    // stepped grandstand: profile rises away from the track
    const rows = 22, depth = 0.85, rise = 0.48, shape = new THREE.Shape();
    shape.moveTo(0, 0);
    for (let r = 0; r < rows; r++) { shape.lineTo(-r * depth, (r + 1) * rise); shape.lineTo(-(r + 1) * depth, (r + 1) * rise); }
    shape.lineTo(-rows * depth, 0); shape.lineTo(0, 0);
    const sg = new THREE.ExtrudeGeometry(shape, { depth: L * 0.85, bevelEnabled: false }); sg.translate(0, 0, -L * 0.425);
    const suv = sg.attributes.uv, spos = sg.attributes.position;
    for (let i = 0; i < suv.count; i++) suv.setXY(i, spos.getZ(i) / 64, spos.getY(i) / (rise * 16));
    const stand = new THREE.Mesh(sg, crowdMat); stand.castShadow = stand.receiveShadow = true;
    stand.rotation.y = -Math.PI / 2;
    const standG = new THREE.Group(); standG.add(stand);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(L * 0.88, 0.5, rows * depth + 4), white); roof.position.set(0, rows * rise + 5, -(rows * depth) / 2 - 1); roof.castShadow = true; standG.add(roof);
    for (let k = -4; k <= 4; k++) { const col2 = new THREE.Mesh(new THREE.BoxGeometry(0.5, rows * rise + 5, 0.5), steel); col2.position.set(k * L * 0.1, (rows * rise + 5) / 2, -rows * depth - 0.5); standG.add(col2); }
    // grandstand detail: end walls, stair aisles, roof trusses, sponsor fascia, a TV platform and a giant screen
    const concreteM = new THREE.MeshStandardMaterial({ map: rep(tx.concrete, 4, 4), color: 0xc9c6bf, roughness: 0.9 });
    for (const sx of [-1, 1]) {
      const end = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateY(-Math.PI / 2), concreteM); end.material.side = THREE.DoubleSide;
      end.position.x = sx * L * 0.425; end.castShadow = true; standG.add(end);
    }
    const aisleG = new THREE.ExtrudeGeometry(shape, { depth: 1.1, bevelEnabled: false }).translate(0, 0.035, -0.55).rotateY(-Math.PI / 2);
    for (let x = -L * 0.425 + 14; x < L * 0.425 - 6; x += 18) { const a = new THREE.Mesh(aisleG, concreteM); a.position.x = x; a.receiveShadow = true; standG.add(a); }
    const roofZ = -(rows * depth) / 2 - 1, roofY = rows * rise + 5;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(L * 0.88, 0.7, 0.5), steel); beam.position.set(0, roofY - 0.6, roofZ + (rows * depth + 4) / 2 - 0.3); standG.add(beam);
    for (let k = -4; k <= 4; k++) {
      const len = rows * depth + 2, br = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, Math.hypot(len, 5)), steel);
      br.position.set(k * L * 0.1, roofY - 2.6, roofZ + 0.6); br.rotation.x = Math.atan2(5, len); standG.add(br);
    }
    const fasciaTex = tx.wall.clone(); fasciaTex.needsUpdate = true; fasciaTex.wrapS = THREE.RepeatWrapping; fasciaTex.repeat.set(L / 160, 1);
    const fascia = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.85, 1.3), new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.6 })); fascia.position.set(0, 0.62, 0.06); standG.add(fascia);
    const roofFascia = new THREE.Mesh(new THREE.PlaneGeometry(L * 0.88, 1.6), new THREE.MeshStandardMaterial({ map: fasciaTex, roughness: 0.6 })); roofFascia.position.set(0, roofY - 0.1, roofZ + (rows * depth + 4) / 2 + 0.02); standG.add(roofFascia);
    const tv = new THREE.Group(), tvPlat = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.25, 3), steel); tv.add(tvPlat);
    const tvCam = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.6, 0.5), new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.4 })); tvCam.position.set(0, 1.25, 0.6); tv.add(tvCam);
    const tvLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 1, 6).translate(0, 0.5, 0), steel); tvLeg.position.set(0, 0.12, 0.6); tv.add(tvLeg);
    for (const rx of [-2.2, 2.2]) { const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1, 3), steel); rail.position.set(rx, 0.6, 0); tv.add(rail); }
    tv.position.set(L * 0.18, roofY + 0.45, roofZ + 6); standG.add(tv);
    // giant screen beside the stand, facing the track: live timing during a race (see App), the logo in the menu
    const scv = document.createElement('canvas'); scv.width = 512; scv.height = 288;
    const scTex = new THREE.CanvasTexture(scv); scTex.colorSpace = THREE.SRGBColorSpace;
    const screen = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.BoxGeometry(13, 7.8, 0.6), new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.5 })); frame.position.y = 9; screen.add(frame);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(12.2, 6.9), new THREE.MeshBasicMaterial({ map: scTex, toneMapped: false })); face.position.set(0, 9, 0.31); screen.add(face);
    for (const lx of [-4, 4]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.6, 5.2, 0.6), steel); leg.position.set(lx, 2.6, 0); screen.add(leg); }
    screen.position.set(L * 0.425 + 10, 0, -3); screen.rotation.y = -0.35; standG.add(screen);
    GFX.bigScreen = { canvas: scv, tex: scTex, t: 0 };
    place(standG, T.wallL[mid] + 7, 0);
    GFX.mainStand = { mid, lat: T.wallL[mid] + 7 + rows * depth / 2, L: L * 0.85, top: rows * rise + 5 };
    world.updateMatrixWorld(true); Crowd.addSpot(stand);
    // flags on poles along the grandstand roof line
    for (let k = -5; k <= 5; k++) {
      const i = (mid + Math.round((k * L * 0.08) / T.ds) + n) % n, tm = TEAMS[(k + 5) % TEAMS.length];
      const o = T.wallL[i] + 5.5, base = W(T.px[i] + T.nx[i] * o, T.py[i] + T.ny[i] * o, roadZ(T, i, o));
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 9, 8).translate(0, 4.5, 0), steel); pole.position.copy(base); world.add(pole);
      const flag = new THREE.Mesh(GFX.flagGeo, flagMaterial(tm)); flag.position.copy(base).add(new THREE.Vector3(0, 8.9, 0)); flag.rotation.y = hd + (k * 0.3); world.add(flag);
    }
  }

  // TV camera towers on the outside of the four tightest corners, and a camera crane over the end of the main straight
  {
    const towerSteel = new THREE.MeshStandardMaterial({ color: 0x8b9096, metalness: 0.7, roughness: 0.45 });
    const camMat = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.4 });
    const tower = () => {
      const g = new THREE.Group(), H = 9;
      for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, H, 0.14).translate(0, H / 2, 0), towerSteel); leg.position.set(x * 1.1, 0, z * 1.1); g.add(leg); }
      for (let y = 1.5; y < H; y += 2.2) for (const r of [0, Math.PI / 2]) { const br = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 0.08), towerSteel); br.position.y = y; br.rotation.y = r; br.position.x = r ? 0 : 0; g.add(br); }
      const deck = new THREE.Mesh(new THREE.BoxGeometry(3, 0.2, 3), towerSteel); deck.position.y = H; deck.castShadow = true; g.add(deck);
      const cam = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.45, 1), camMat); cam.position.set(0, H + 1.3, 0); g.add(cam);
      const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.6, 12).rotateX(Math.PI / 2), camMat); lens.position.set(0, H + 1.3, 0.75); g.add(lens);
      const um = new THREE.Mesh(new THREE.ConeGeometry(1.1, 0.5, 10), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 })); um.position.y = H + 2.6; g.add(um);
      return g;
    };
    const apexes = [];
    for (let i = 0; i < n; i += 4) { const k = Math.abs(T.kapW[i]); if (k > 1 / 90 && apexes.every((a) => Math.min(Math.abs(a.i - i), n - Math.abs(a.i - i)) > 200 / T.ds)) apexes.push({ i, k }); }
    apexes.sort((a, b) => b.k - a.k).slice(0, 4).forEach(({ i }) => {
      const side = T.kapW[i] > 0 ? -1 : 1, off = (side > 0 ? T.wallL[i] : T.wallR[i]) + 14, x = T.px[i] + T.nx[i] * off * side, y = T.py[i] + T.ny[i] * off * side;
      if (pitArea(x, y)) return;
      const t = tower(); t.position.copy(W(x, y, hAt(x, y))); t.lookAt(W(T.px[i], T.py[i], 0).setY(t.position.y)); world.add(t);
    });
    // crane: a long boom with a camera over the run to the first corner
    const j = Math.round(Math.min(T.length * 0.12, 260) / T.ds) % n, cOff = T.wallR[j] + 10;
    const cx = T.px[j] - T.nx[j] * cOff, cy = T.py[j] - T.ny[j] * cOff;
    if (!pitArea(cx, cy)) {
      const cr = new THREE.Group(), mast = new THREE.Mesh(new THREE.BoxGeometry(0.6, 14, 0.6).translate(0, 7, 0), towerSteel); cr.add(mast);
      const boom = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 16).translate(0, 0, 8), towerSteel); boom.position.y = 14; boom.rotation.x = 0.25; cr.add(boom);
      const ccam = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.8), camMat); ccam.position.set(0, 14 - Math.sin(0.25) * 16 - 0.5, Math.cos(0.25) * 16); cr.add(ccam);
      const base = new THREE.Mesh(new THREE.BoxGeometry(3, 0.8, 3).translate(0, 0.4, 0), new THREE.MeshStandardMaterial({ color: 0xf2b705, roughness: 0.6 })); cr.add(base);
      cr.position.copy(W(cx, cy, hAt(cx, cy))); cr.lookAt(W(T.px[j], T.py[j], 0).setY(cr.position.y)); world.add(cr);
    }
  }
  // braking boards and corner grandstands
  const boardMat = {}; const boardTex = {};
  [100, 200, 300].forEach((d) => { boardTex[d] = canvasTex(128, 128, (g) => { g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, 128, 128); g.fillStyle = '#111'; g.font = '800 70px "Saira Condensed", Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(d), 64, 68); }, { clamp: true }); });
  T.brakeZones.forEach((apex, bzk) => {
    let entry = apex; const vmin = T.lineV[apex];
    for (let j = 1; j < 200; j++) { const k = (apex - j + n) % n; if (T.lineV[k] > vmin + 30) { entry = k; break; } }
    [100, 200, 300].forEach((d) => {
      const i = (entry + Math.round(-d / T.ds) + n * 2 + Math.round(60 / T.ds)) % n;
      const side = T.lineO[i] > 0 ? 1 : -1, off = (side > 0 ? T.wallL : T.wallR)[i] - 0.5;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.1), boardMat[d] || (boardMat[d] = new THREE.MeshStandardMaterial({ map: boardTex[d], roughness: 0.6 }))); // shared, so the boards merge into a few draws
      m.position.copy(W(T.px[i] + T.nx[i] * off * side, T.py[i] + T.ny[i] * off * side, 1.9 + roadZ(T, i, off * side))); m.rotation.y = Math.atan2(T.ty[i], T.tx[i]) - Math.PI / 2; world.add(m);
      const pole = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.4, 0.08), steel); pole.position.copy(m.position); pole.position.y = m.position.y - 1.2; world.add(pole);
    });
    if (bzk % 2 === 0) {
      const side = T.kapW[apex] > 0 ? -1 : 1, off = (side > 0 ? T.wallL : T.wallR)[apex] + 10;
      const x = T.px[apex] + T.nx[apex] * off * side, y = T.py[apex] + T.ny[apex] * off * side;
      if (trackDistance(T, x, y, -1, 0, 2).d > off - 3 && !pitArea(x, y)) {
        const st = cornerStand(64, 12, white, steel, crowdMat, rng, quality); keepOut.push({ x, y, r: 42 });
        st.position.copy(W(x, y, hAt(x, y))); st.rotation.y = Math.atan2(T.ty[apex], T.tx[apex]) + (side > 0 ? 0 : Math.PI); world.add(st); world.updateMatrixWorld(true); if (st.userData.fill) st.userData.fill();
        if (quality >= 1) {
          // TV camera tower beside the stand
          const tw = new THREE.Group(), leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, 8, 0.3), steel); leg.position.y = 4; tw.add(leg);
          const plat = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.15, 2.2), steel); plat.position.y = 8; tw.add(plat);
          const cam = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.45), new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.5 })); cam.position.set(0, 8.6, 0); tw.add(cam);
          const ap = (apex + Math.round(25 / T.ds)) % n, o2 = off - 4;
          { const tx2 = T.px[ap] + T.nx[ap] * o2 * side, ty2 = T.py[ap] + T.ny[ap] * o2 * side, hz = hAt(tx2, ty2); tw.position.copy(W(tx2, ty2, hz)); tw.lookAt(W(T.px[apex], T.py[apex], 8.6 + hz)); } world.add(tw);
        }
      }
    }
  });
  // advertising bridge across the longest straight
  {
    let best = 0, bi = 0, run = 0;
    for (let i = 0; i < n * 2; i++) { const k = i % n; if (T.aeroZone[k]) { run++; if (run > best) { best = run; bi = k; } } else run = 0; }
    if (best > 40) {
      const i = (bi - Math.round(best / 2) + n) % n, wdt = T.wallL[i] + T.wallR[i] + 4, off = (T.wallL[i] - T.wallR[i]) / 2;
      const ad = new THREE.MeshStandardMaterial({ map: rep(tx.wall, 0.4, 1), roughness: 0.5 });
      const br = new THREE.Group();
      const deck = new THREE.Mesh(new THREE.BoxGeometry(4, 3.2, wdt), [ad, ad, white, white, white, white]); deck.position.y = 9; deck.castShadow = true; br.add(deck);
      for (const s of [1, -1]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(2, 8, 2), white); leg.position.set(0, 4, s * (wdt / 2)); leg.castShadow = true; br.add(leg); }
      br.position.copy(W(T.px[i] + T.nx[i] * off, T.py[i] + T.ny[i] * off, roadZ(T, i, off))); br.rotation.y = Math.atan2(T.ty[i], T.tx[i]); world.add(br);
    }
  }

  // ---- vegetation and buildings ----
  const placeAround = (count, minExtra, spread, fn) => {
    let placed = 0;
    for (let a = 0; a < count * 6 && placed < count; a++) {
      const i = (rng() * n) | 0, side = rng() < 0.5 ? 1 : -1, wall = (side > 0 ? T.wallL : T.wallR)[i];
      const off = wall + minExtra + Math.pow(rng(), 1.5) * spread;
      const x = T.px[i] + T.nx[i] * off * side + (rng() - 0.5) * 30, y = T.py[i] + T.ny[i] * off * side + (rng() - 0.5) * 30;
      const q = trackDistance(T, x, y, -1, 0, 2);
      if (q.i >= 0 && q.d < Math.max(T.wallL[q.i], T.wallR[q.i]) + minExtra) continue;
      if (pitArea(x, y)) continue;
      if (fn(x, y, i)) placed++;
    }
  };
  // trees: full 3D near the circuit (the same number per preset as before); further out they are flat pictures of the
  // same trees that turn to face the camera (two triangles each), so every preset shows a proper treeline
  const nTrees = Math.round(th.trees * [0.15, 0.6, 1, 1.5][quality]), nFar = Math.round(Math.min(th.trees * [0.25, 0.35, 0.45, 0.4][quality], [400, 700, 1000, 1300][quality])); // forests already have plenty of real trees
  if (nTrees > 0) {
    const kinds = th.treeKind === 'mixed' ? ['broad', 'pine'] : [th.treeKind];
    const barkMat = new THREE.MeshStandardMaterial({ map: tx.bark, roughness: 1 });
    const far = [], NEAR = 150;
    kinds.forEach((kind) => {
      const cnt = Math.round(nTrees / kinds.length), cntFar = Math.round(nFar / kinds.length);
      const A = treeAssets(kind);
      const crown = new THREE.InstancedMesh(A.crown, A.mat, cnt), trunk = new THREE.InstancedMesh(A.trunk, A.barkMat || barkMat, cnt);
      const base = new THREE.Color(kind === 'pine' ? '#97b19a' : kind === 'palm' ? '#e2ecc0' : '#c4d6a0'), tmp = new THREE.Color(); // pines: dark green, not black
      let k = 0, kf = 0;
      placeAround(cnt + cntFar, 6, kind === 'pine' ? 300 : 360, (x, y) => {
        // woods grow in patches; a few trees stand alone
        if (NZ.fbm(x / 260, y / 260, 3) < 0.47 && rng() > 0.12) return false;
        const sc = 0.7 + rng() * 0.65, shape = rng(); // round, tall or spreading crowns
        const sy = sc * (shape < 0.33 ? 1.25 : shape < 0.66 ? 0.95 : 0.82), sxz = sc * (shape < 0.33 ? 0.82 : shape < 0.66 ? 1 : 1.22);
        q4.setFromAxisAngle(UP, rng() * 6.28); p4.set(x, hAt(x, y) - 0.3, -y); m4.compose(p4, q4, new THREE.Vector3(sxz, sy, sxz));
        tmp.copy(base).offsetHSL((rng() - 0.5) * 0.05, (rng() - 0.5) * 0.15, (rng() - 0.5) * 0.14);
        const q = trackDistance(T, x, y, -1, 0, 2), isNear = q.i >= 0 && q.d < NEAR;
        if ((isNear || kf >= cntFar) && k < cnt) { crown.setMatrixAt(k, m4); trunk.setMatrixAt(k, m4); crown.setColorAt(k, tmp); k++; return true; }
        if (kf < cntFar && !isNear) { far.push({ kind, x, y: hAt(x, y) - 0.3, z: -y, sxz, sy, col: tmp.clone() }); kf++; return true; }
        return false;
      });
      crown.count = trunk.count = k; crown.castShadow = quality >= 2; crown.receiveShadow = true; trunk.castShadow = quality >= 3;
      world.add(crown, trunk);
      if (PHONE_GFX && k) treeSwap(kind, crown, trunk, k, far);
    });
    if (far.length) { const bb = treeBillboards(far); world.add(bb); if (GFX.treeLod) GFX.treeLod.bb = bb; }
  }
  // grass tufts on the verges and just beyond the barriers
  const nGrass = desert || street ? 0 : [0, 7000, 18000, 32000][quality];
  if (nGrass > 0) {
    const tuft = new THREE.InstancedMesh(GFX.grassTuft, GFX.grassMat, nGrass);
    const gc = new THREE.Color(th.ground).lerp(new THREE.Color('#ffffff'), 0.36).multiplyScalar(1.12), tmp = new THREE.Color(); // (lit on both sides now, so no longer pushed bright to make up for the dark backs)
    let k = 0;
    for (let a = 0; a < nGrass * 3 && k < nGrass; a++) {
      const i = (rng() * n) | 0, side = rng() < 0.5 ? 1 : -1, wall = (side > 0 ? T.wallL : T.wallR)[i];
      const onVerge = grassVerge && rng() < 0.55 && !(side > 0 ? T.gravelL : T.gravelR)[i];
      const off = onVerge ? lerp(hw + 1.8, wall - 0.4, rng()) : wall + 0.8 + Math.pow(rng(), 1.8) * 26;
      if (onVerge && wall - 0.4 < hw + 1.8) continue;
      const x = T.px[i] + T.nx[i] * off * side + (rng() - 0.5) * 2, y = T.py[i] + T.ny[i] * off * side + (rng() - 0.5) * 2;
      if (pitArea(x, y)) continue;
      const q = trackDistance(T, x, y, i, 0, 1);
      if (q.i >= 0 && q.d < hw + 1.7) continue;
      const sc = 0.6 + rng() * 0.9;
      q4.setFromAxisAngle(UP, rng() * 6.28); p4.set(x, onVerge ? roadZ(T, i, off * side) : hAt(x, y) + 0.12, -y); m4.compose(p4, q4, new THREE.Vector3(sc, sc * (0.7 + rng() * 0.7), sc));
      tuft.setMatrixAt(k, m4); tmp.copy(gc).offsetHSL((rng() - 0.5) * 0.04, (rng() - 0.5) * 0.1, (rng() - 0.5) * 0.12); tuft.setColorAt(k, tmp); k++;
    }
    tuft.count = k; tuft.receiveShadow = true; world.add(tuft);
  }
  // rubber laid down under braking, on the racing line into each big stop
  const skidMat = decal(new THREE.MeshBasicMaterial({ map: tx.skid, color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false }), 3.5);
  T.brakeZones.forEach((apex) => {
    let entry = apex; const vmin = T.lineV[apex];
    for (let j = 1; j < 220; j++) { const k2 = (apex - j + n) % n; if (T.lineV[k2] > vmin + 45) { entry = k2; break; } }
    const span = (apex - entry + n) % n, inZone = (i) => ((i - entry + n) % n) <= span;
    for (const off of [-0.76, 0.76]) for (const lane of [0, 1]) {
      const o2 = off + (lane ? 0.5 : -0.5) * 0.3;
      add(ribbon(T, (i) => T.lineO[i] + o2 + 0.2, (i) => T.lineO[i] + o2 - 0.2, { vScale: 30, include: inZone }), skidMat, { rs: false });
    }
  });
  // marshal posts behind the barriers
  {
    // each post carries a flag light panel facing the track; the race lights it (yellow, blue) through the instance colour,
    // which only the panel uses (the hut keeps its own colours): GFX.marshal.set(k, colour)
    const hut = new THREE.BoxGeometry(1.8, 2.3, 1.8).translate(0, 1.15, 0), panel = new THREE.BoxGeometry(0.95, 0.62, 0.06).translate(0, 1.75, 0.93);
    const postGeo = mergeGeos([hut, panel]), nh = hut.index ? hut.index.count : hut.attributes.position.count;
    postGeo.setAttribute('aPanel', new THREE.Float32BufferAttribute(Array.from({ length: postGeo.attributes.position.count }, (_, v) => (v >= nh ? 1 : 0)), 1));
    const pmat = new THREE.MeshStandardMaterial({ map: tx.marshal, roughness: 0.7 });
    pmat.onBeforeCompile = (sh) => {
      sh.vertexShader = 'attribute float aPanel; varying float vPanel;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vPanel = aPanel;');
      sh.fragmentShader = 'varying float vPanel;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', 'if (vPanel > 0.5) diffuseColor.rgb = vec3(0.03);')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_INSTANCING_COLOR\n if (vPanel > 0.5) totalEmissiveRadiance += vColor * 3.0;\n#endif');
    };
    const post = new THREE.InstancedMesh(postGeo, pmat, 64), postIdx = [];
    let k = 0;
    for (let i = 0; i < n && k < 64; i += Math.round(380 / T.ds)) {
      const side = k % 2 ? 1 : -1, off = ((side > 0 ? T.wallL : T.wallR)[i] + 2.4) * side;
      const x = T.px[i] + T.nx[i] * off, y = T.py[i] + T.ny[i] * off;
      if (trackDistance(T, x, y, -1, 0, 1).d < Math.abs(off) - 0.5 || pitArea(x, y)) continue;
      q4.setFromAxisAngle(UP, Math.atan2(T.ty[i], T.tx[i]) + (side > 0 ? 0 : Math.PI)); p4.set(x, roadZ(T, i, off), -y); m4.compose(p4, q4, s1); post.setMatrixAt(k, m4); post.setColorAt(k, cc.set(0)); postIdx.push(i); k++;
    }
    post.count = k; post.castShadow = true; world.add(post);
    GFX.marshal = { mesh: post, idx: postIdx, key: '' };
  }
  // ---- buildings: on street circuits a continuous street wall facing the track (shops at street level, towers on
  // podiums, tiled roofs, a city climbing the hills behind); elsewhere scattered blocks. All of them are one draw call:
  // each building picks its look from the facade image in the shader
  if (th.buildings > 0) GFX.city = buildCity({ T, th, world, quality, rng, street, night, hAt, pitArea, keepOut, R0, cx, cy, add, lineMat, steel: new THREE.MeshStandardMaterial({ color: 0x2f3a34, metalness: 0.6, roughness: 0.45 }) });
  if (night) {
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.35, 24, 8).translate(0, 12, 0), steel, 500);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(3.2, 1.8, 0.5), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff3dc, emissiveIntensity: 6 }), 500);
    let k = 0;
    for (let i = 0; i < n && k < 500; i += Math.round(60 / T.ds)) {
      const side = (k % 2) ? 1 : -1, off = ((side > 0 ? T.wallL : T.wallR)[i] + 6) * side;
      const x = T.px[i] + T.nx[i] * off, y = T.py[i] + T.ny[i] * off;
      if (trackDistance(T, x, y, -1, 0, 1).d < Math.abs(off) - 1 || pitArea(x, y)) continue;
      q4.setFromAxisAngle(UP, Math.atan2(T.ty[i], T.tx[i]) + Math.PI / 2);
      p4.set(x, hAt(x, y), -y); m4.compose(p4, q4, s1); poles.setMatrixAt(k, m4);
      p4.y += 24; m4.compose(p4, q4, s1); heads.setMatrixAt(k, m4); k++;
    }
    poles.count = heads.count = k; world.add(poles, heads);
  }
  staticBatch(world, T);
  return { world, lightMats, wetMats: [asphaltMat] };
}

// ---- the city -------------------------------------------------------------------------------------------------------
// Buildings are instances of one geometry: a unit box plus a gable roof that stays flat unless the instance gives it a
// height. Per instance: aStyle = (upper-floor tile, ground-floor tile or -1, blank sides 0/1, roof height in m).
// Storeys are 3.2 m, ground floors 4.5 m; the shader tiles the facade image by the building's real size in metres.
function cityGeometry() {
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0).toNonIndexed();
  const pos = [], nor = [], part = [], ridge = [];
  const bp = box.attributes.position, bn = box.attributes.normal;
  for (let i = 0; i < bp.count; i++) { pos.push(bp.getX(i), bp.getY(i), bp.getZ(i)); nor.push(bn.getX(i), bn.getY(i), bn.getZ(i)); part.push(Math.abs(bn.getY(i)) > 0.5 ? 1 : 0); ridge.push(0); }
  // gable roof along x: two slopes (front/back) and two gable ends; the ridge vertices rise by the roof height
  const tri = (a, b, c, n, pt) => { for (const v of [a, b, c]) { pos.push(v[0], v[1], v[2]); nor.push(n[0], n[1], n[2]); part.push(pt); ridge.push(v[3]); } };
  const A = [-0.5, 1, 0.5, 0], B = [0.5, 1, 0.5, 0], Cc = [0.5, 1, 0, 1], D = [-0.5, 1, 0, 1], E = [-0.5, 1, -0.5, 0], F = [0.5, 1, -0.5, 0];
  const sl = Math.SQRT1_2;
  tri(A, B, Cc, [0, sl, sl], 2); tri(A, Cc, D, [0, sl, sl], 2);   // front slope
  tri(F, E, D, [0, sl, -sl], 2); tri(F, D, Cc, [0, sl, -sl], 2);  // back slope
  tri(B, F, Cc, [1, 0, 0], 3); tri(E, A, D, [-1, 0, 0], 3);       // gable ends
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1)); g.setAttribute('aRidge', new THREE.Float32BufferAttribute(ridge, 1));
  g.computeBoundingSphere(); g.boundingSphere.radius = 1.6;
  return g;
}
function cityMaterial(quality, night) {
  const S = quality >= 2 ? 1024 : quality === 1 ? 512 : 256;
  const mat = new THREE.MeshStandardMaterial({ map: facadeAtlas(S), roughness: 0.85, metalness: 0 });
  mat.userData.night = night;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = { value: night ? 1 : 0 };
    sh.vertexShader = 'attribute float aPart; attribute float aRidge; attribute vec4 aStyle; varying vec2 vM; varying float vPart; varying vec4 vSty; varying float vSide; varying vec2 vSeed;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 isc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        transformed.y += aRidge * aStyle.w / isc.y;
        vPart = aPart; vSty = aStyle; vSeed = instanceMatrix[3].xz; vSide = 0.0;
        float yM = position.y * isc.y;
        if (aPart > 1.5 && aPart < 2.5) vM = vec2((position.x + 0.5) * isc.x, (0.5 - abs(position.z)) * length(vec2(isc.z, aStyle.w * 2.0)));
        else if (aPart > 0.5 && aPart < 1.5) vM = vec2((position.x + 0.5) * isc.x, (position.z + 0.5) * isc.z);
        else if (abs(normal.z) > 0.5) vM = vec2((normal.z > 0.0 ? position.x + 0.5 : 0.5 - position.x) * isc.x, yM + aRidge * aStyle.w);
        else { vM = vec2((normal.x > 0.0 ? 0.5 - position.z : position.z + 0.5) * isc.z, yM + aRidge * aStyle.w); vSide = aStyle.z; }`);
    sh.fragmentShader = 'uniform float uNight; varying vec2 vM; varying float vPart; varying vec4 vSty; varying float vSide; varying vec2 vSeed; float cityGlass = 0.0;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `
        float cell; vec2 L;
        if (vPart > 1.5 && vPart < 2.5) { cell = 15.0; L = vM / 7.0; }
        else if (vPart > 0.5 && vPart < 1.5) { cell = 12.0; L = vM / 7.0; }
        else {
          float gH = (vSty.y >= 0.0 && vSide < 0.5) ? 4.5 : 0.0;
          if (vM.y < gH) { cell = vSty.y; L = vec2(vM.x / 7.0, vM.y / 4.5); }
          else { cell = vSide > 0.5 ? 14.0 : vSty.x; L = vec2(vM.x / 7.0, (vM.y - gH) / 6.4); }
        }
        vec2 grid = vec2(mod(cell, 4.0), 3.0 - floor(cell / 4.0));
        vec2 auv = (grid + clamp(fract(L), 0.004, 0.996)) / 4.0;
        vec4 fac = textureGrad(map, auv, dFdx(L) * 0.25, dFdy(L) * 0.25);
        cityGlass = (vPart < 0.5 || vPart > 2.5) ? 1.0 - smoothstep(0.62, 0.8, fac.a) : 0.0;
        diffuseColor.rgb *= fac.rgb;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, 0.1, cityGlass);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n metalnessFactor = mix(metalnessFactor, 0.4, cityGlass);')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (uNight > 0.5 && cityGlass > 0.5) {
          vec2 wid = floor(vec2(vM.x / 1.75, vM.y / 3.2)) + floor(vSeed * 0.37);
          float hh = fract(sin(dot(wid, vec2(12.9898, 78.233))) * 43758.5453);
          float shop = (vSty.y >= 0.0 && vM.y < 4.5) ? 1.0 : 0.0;
          float lit = max(shop, step(hh, 0.36));
          totalEmissiveRadiance += lit * mix(vec3(1.0, 0.72, 0.42), vec3(0.75, 0.85, 1.0), step(0.27, hh) * (1.0 - shop)) * (0.55 + 0.45 * fract(hh * 7.0));
        }`);
  };
  mat.customProgramCacheKey = () => 'city' + (night ? 1 : 0);
  return mat;
}
function buildCity(o) {
  const { T, th, world, quality, rng, street, night, hAt, pitArea, keepOut, R0, cx, cy, add, lineMat, steel } = o, n = T.n;
  const m4 = new THREE.Matrix4(), q4 = new THREE.Quaternion(), p4 = new THREE.Vector3(), s4 = new THREE.Vector3(), cc = new THREE.Color(), UP = new THREE.Vector3(0, 1, 0);
  const F = FACADE, list = [], detail = [], foot = [];
  const montealto = T.spec.id === 'montealto';
  // looks per circuit: the Riviera is Mediterranean, Monte Alto brighter and more modern; scattered blocks elsewhere are offices and flats
  const country = ['forest', 'parkland', 'prairie', 'airfield'].includes(T.spec.theme);
  const uppers = street ? (montealto ? [F.PASTEL, F.MODERN, F.OFFICE, F.OCHRE, F.GLASS, F.APT] : [F.APT, F.APT, F.OCHRE, F.HOTEL, F.STONE, F.PASTEL, F.MODERN, F.GLASS]) : country ? [F.APT, F.STONE, F.PASTEL, F.MODERN] : [F.OFFICE, F.MODERN, F.GLASS, F.APT];
  const tints = street ? (montealto ? ['#ffffff', '#fff3e6', '#f2fbff', '#fff0f4', '#f7ffe9', '#fff8dc'] : ['#ffffff', '#fffaf0', '#fff4e4', '#fbf6ef', '#fffdf7']) : ['#ffffff', '#f4f6f8', '#fbfaf6'];
  const groundFor = (up) => up === F.GLASS || up === F.OFFICE ? F.LOBBY : up === F.HOTEL ? F.ARCH : up === F.STONE ? F.RUSTIC : [F.CAFE, F.SHOP, F.SHOP, F.CAFE][(rng() * 4) | 0];
  // footprints may touch but not overlap (oriented rectangles); keep-out circles round stands and towers
  const axes = (f) => [[Math.cos(f.hd), Math.sin(f.hd), f.w / 2], [Math.sin(f.hd), -Math.cos(f.hd), f.d / 2]];
  const overlap = (A, B) => {
    const a = axes(A), b = axes(B), dx = B.x - A.x, dy = B.y - A.y;
    for (const [lx, ly] of a.concat(b)) { const ra = a.reduce((s, e) => s + e[2] * Math.abs(e[0] * lx + e[1] * ly), 0), rb = b.reduce((s, e) => s + e[2] * Math.abs(e[0] * lx + e[1] * ly), 0); if (Math.abs(dx * lx + dy * ly) > ra + rb - 0.4) return false; }
    return true;
  };
  const clear = (x, y, hd, w, d) => { const me = { x, y, hd, w, d }; for (const f of foot) if (Math.abs(f.x - x) < 80 && Math.abs(f.y - y) < 80 && overlap(f, me)) return false; const r = Math.max(w, d) / 2; for (const k of keepOut) if ((k.x - x) ** 2 + (k.y - y) ** 2 < (k.r + r) ** 2) return false; return true; };
  // footprint corners and centre stay clear of the track (walls plus a pavement)
  const fits = (x, y, hd, w, d, margin) => {
    const c = Math.cos(hd), s = Math.sin(hd);
    for (const [a, b] of [[0, 0], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0, -0.5], [0, 0.5], [-0.5, 0], [0.5, 0]]) {
      const px = x + c * a * w - s * b * d, py = y + s * a * w + c * b * d, q = trackDistance(T, px, py, -1, 0, 2);
      if (q.i >= 0 && q.d < Math.max(T.wallL[q.i], T.wallR[q.i]) + margin) return false;
      if (pitArea(px, py)) return false;
    }
    return true;
  };
  // one building: (x, y) centre, hd heading of its front (+z faces the track when face=1), w along the street, d deep
  const addB = (x, y, hd, w, d, h, up, gr, sides, roof, tint) => {
    list.push({ x, y, hd, w, d, h, up, gr, sides, roof, tint, z: hAt(x, y) - 0.6 });
    foot.push({ x, y, hd, w, d });
  };
  const storeys = (k, ground) => (ground ? 4.5 : 0) + k * 3.2 + 0.7;
  const nTarget = Math.round(th.buildings * (quality >= 2 ? 1 : quality === 1 ? 0.6 : 0.4));
  if (street) {
    // the street wall: walk each side of the lap placing buildings shoulder to shoulder, with side streets now and then
    for (const side of [1, -1]) {
      let i = (rng() * 20) | 0, sinceGap = 0;
      while (i < n && list.length < nTarget * 0.62) {
        const wall = (side > 0 ? T.wallL : T.wallR)[i];
        const w = 13 + rng() * 15, d = 14 + rng() * 12, setback = wall + 4.5 + rng() * 2.5;
        const ic = (i + Math.round(w / 2 / T.ds)) % n;
        const hd = Math.atan2(T.ty[ic], T.tx[ic]) + (side > 0 ? 0 : Math.PI);
        const x = T.px[ic] + T.nx[ic] * side * (setback + d / 2), y = T.py[ic] + T.ny[ic] * side * (setback + d / 2);
        if (fits(x, y, hd, w, d, 3.5) && clear(x, y, hd, w, d)) {
          const up = uppers[(rng() * uppers.length) | 0], tower = up === F.GLASS || (up === F.OFFICE && rng() < 0.5);
          const k = tower ? 8 + ((rng() * 12) | 0) : 3 + ((rng() * (montealto ? 4 : 6)) | 0);
          const pitched = !tower && (up === F.APT || up === F.PASTEL || up === F.STONE || up === F.OCHRE) && rng() < 0.55;
          if (tower && rng() < 0.6) {
            // a tower on a podium: the podium fronts the street, the tower steps back
            addB(x, y, hd, w, d, storeys(1, true), F.OFFICE, F.LOBBY, 1, 0, '#ffffff');
            const tw = w * 0.7, td = d * 0.6, back = d * 0.15;
            list.push({ x: x - Math.sin(hd) * back, y: y + Math.cos(hd) * back, hd, w: tw, d: td, h: storeys(k, false) + storeys(1, true), up: F.GLASS, gr: -1, sides: 0, roof: 0, tint: '#ffffff', z: hAt(x, y) - 0.6 });
          } else addB(x, y, hd, w, d, storeys(k, true), up, groundFor(up), 1, pitched ? 2 + rng() * 2.5 : 0, tints[(rng() * tints.length) | 0]);
          i += Math.max(2, Math.round((w + 0.3) / T.ds)); sinceGap++;
          if (sinceGap > 2 + rng() * 4) { i += Math.round((9 + rng() * 6) / T.ds); sinceGap = 0; } // a side street
        } else i += 2;
      }
    }
    // a second row behind, taller, for depth
    const first = list.slice();
    for (const b of first) {
      if (rng() < 0.35 || list.length > nTarget * 0.8) continue;
      const back = b.d / 2 + 10 + rng() * 8 + 9, x = b.x - Math.sin(b.hd) * back, y = b.y + Math.cos(b.hd) * back; // behind it, away from the track
      const w = 14 + rng() * 16, d = 14 + rng() * 14;
      if (!fits(x, y, b.hd, w, d, 8) || !clear(x, y, b.hd, w, d)) continue;
      const up = uppers[(rng() * uppers.length) | 0], k = (up === F.GLASS ? 10 : 4) + ((rng() * 10) | 0);
      addB(x, y, b.hd, w, d, storeys(k, false), up, -1, 1, 0, tints[(rng() * tints.length) | 0]);
    }
    // the town climbing the hills behind: tight clusters of small blocks (narrow streets between them), turned to
    // the same few angles within a cluster, thinning out up the slopes
    const nHill = Math.round(nTarget * 0.7);
    for (let cl = 0, placed = 0; cl < 60 && placed < nHill; cl++) {
      const ang = rng() * Math.PI * 2, r = R0 - 100 + Math.pow(rng(), 1.4) * 800, ccx = cx + Math.cos(ang) * r, ccy = cy + Math.sin(ang) * r;
      const q0 = trackDistance(T, ccx, ccy, -1, 0, 2); if (q0.i >= 0 && q0.d < 140) continue;
      const hd0 = rng() * Math.PI, size = 50 + rng() * 90, per = 8 + ((rng() * 14) | 0);
      for (let a = 0, k = 0; a < per * 4 && k < per && placed < nHill; a++) {
        const u = (rng() - 0.5) * size, v = (rng() - 0.5) * size * 0.7, x = ccx + Math.cos(hd0) * u - Math.sin(hd0) * v, y = ccy + Math.sin(hd0) * u + Math.cos(hd0) * v;
        const q = trackDistance(T, x, y, -1, 0, 2); if (q.i >= 0 && q.d < 110) continue;
        const w = 10 + rng() * 12, d = 9 + rng() * 10, hd = hd0 + (rng() < 0.5 ? 0 : Math.PI / 2), up = uppers[(rng() * uppers.length) | 0];
        if (!clear(x, y, hd, w, d)) continue;
        foot.push({ x, y, hd, w, d });
        list.push({ x, y, hd, w, d, h: storeys(1 + ((rng() * 4) | 0), false), up: up === F.GLASS ? F.APT : up, gr: -1, sides: 0, roof: rng() < 0.7 ? 1.8 + rng() * 1.6 : 0, tint: tints[(rng() * tints.length) | 0], z: hAt(x, y) - 1.2 });
        k++; placed++;
      }
    }
  } else {
    // scattered blocks round the circuit (offices, flats, the odd glass building), as before but with real facades
    let placed = 0;
    for (let a = 0; a < nTarget * 6 && placed < nTarget; a++) {
      const i = (rng() * n) | 0, side = rng() < 0.5 ? 1 : -1, wall = (side > 0 ? T.wallL : T.wallR)[i];
      const off = wall + 30 + Math.pow(rng(), 1.5) * 500;
      const x = T.px[i] + T.nx[i] * off * side + (rng() - 0.5) * 30, y = T.py[i] + T.ny[i] * off * side + (rng() - 0.5) * 30;
      const w = 14 + rng() * 22, d = 14 + rng() * 22, hd = Math.atan2(T.ty[i], T.tx[i]) + (side > 0 ? 0 : Math.PI);
      if (!fits(x, y, hd, w, d, 10) || !clear(x, y, hd, w, d)) continue;
      const up = uppers[(rng() * uppers.length) | 0];
      if (country) addB(x, y, hd, w * 0.6, d * 0.6, storeys(1 + ((rng() * 2) | 0), false), up, -1, 0, up === F.MODERN ? 0 : 2 + rng() * 2, tints[(rng() * tints.length) | 0]); // a village house or farm with a tiled roof
      else addB(x, y, hd, w, d, storeys(1 + ((rng() * 5) | 0), true), up, groundFor(up), 0, 0, tints[(rng() * tints.length) | 0]);
      placed++;
    }
  }
  if (!list.length) return null;
  // ---- the instances ----
  const geo = cityGeometry(), mat = cityMaterial(quality, night);
  const inst = new THREE.InstancedMesh(geo, mat, list.length);
  const sty = new Float32Array(list.length * 4);
  list.forEach((b, k) => {
    // three.js turns heading a about +y; the building's +z face should face the track: local +z = (sin a, cos a) in world xz
    q4.setFromAxisAngle(UP, b.hd); p4.set(b.x, b.z, -b.y); s4.set(b.w, b.h + 0.6, b.d); m4.compose(p4, q4, s4); inst.setMatrixAt(k, m4);
    cc.set(b.tint); inst.setColorAt(k, cc);
    sty.set([b.up, b.gr, b.sides, b.roof], k * 4);
  });
  geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(sty, 4));
  inst.castShadow = quality >= 2; inst.receiveShadow = true; inst.frustumCulled = false; world.add(inst);
  // ---- depth where you can see it (Balanced and up): balconies, cornices, roof units and aerials, all one draw call ----
  if (quality >= 2) {
    const box = (b, lx, ly, lz, sx, sy, sz, col) => detail.push({ b, lx, ly, lz, sx, sy, sz, col });
    for (const b of list) {
      const near = trackDistance(T, b.x, b.y, -1, 0, 2); if (near.i < 0 || near.d > 90) continue;
      const front = b.d / 2, floors = Math.floor((b.h - (b.gr >= 0 ? 4.5 : 0) - 0.7) / 3.2), y0 = b.gr >= 0 ? 4.5 : 0;
      if (b.up === F.MODERN || b.up === F.OCHRE) for (let f = 0; f < floors; f++) { const y = y0 + f * 3.2; box(b, 0, y + 0.05, front + 0.55, b.w - 0.4, 0.22, 1.1, '#d8d6d0'); box(b, 0, y + 0.6, front + 1.07, b.w - 0.4, 0.9, 0.04, b.up === F.MODERN ? '#9fb4bd' : '#2a2d31'); }
      if (b.up === F.HOTEL || b.up === F.STONE) { box(b, 0, b.h - 0.6, front + 0.2, b.w + 0.3, 0.4, 0.45, '#e2d8c6'); for (let f = 1; f < floors; f += 2) box(b, 0, y0 + f * 3.2 - 0.05, front + 0.12, b.w, 0.18, 0.25, '#e8dfd0'); }
      if (b.gr >= 0) box(b, 0, 4.35, front + 0.2, b.w, 0.3, 0.45, '#d9d2c4'); // the ledge over the shops
      if (!b.roof) { const nAc = 1 + ((rng() * 3) | 0); for (let a = 0; a < nAc; a++) box(b, (rng() - 0.5) * b.w * 0.6, b.h + 0.6, (rng() - 0.5) * b.d * 0.6, 1.4, 1.0, 1.0, '#c9ccce'); if (rng() < 0.35) box(b, (rng() - 0.5) * b.w * 0.5, b.h + 0.6, (rng() - 0.5) * b.d * 0.5, 0.08, 3 + rng() * 4, 0.08, '#55595e'); }
    }
    if (detail.length) {
      const dm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 0.75 }), detail.length);
      const local = new THREE.Vector3(), base = new THREE.Matrix4(), sm = new THREE.Matrix4();
      detail.forEach((e, k) => {
        const b = e.b; q4.setFromAxisAngle(UP, b.hd); base.compose(p4.set(b.x, b.z, -b.y), q4, s4.set(1, 1, 1));
        local.set(e.lx, e.ly, e.lz).applyMatrix4(base); sm.compose(local, q4, s4.set(e.sx, e.sy, e.sz)); dm.setMatrixAt(k, sm); dm.setColorAt(k, cc.set(e.col));
      });
      dm.castShadow = quality >= 3; dm.receiveShadow = true; world.add(dm);
    }
  }
  // ---- street details (street circuits) ----
  let lamps = 0, cafes = 0, crossings = 0;
  if (street) {
    // painted pedestrian crossings on the straights: white stripes along the road, a metre apart (same paint as the lines)
    const pos = [], idx = [], hw = T.hw;
    for (let i = 40; i < n - 40; i += Math.round(420 / T.ds)) {
      let k = i; while (k < i + 60 && Math.abs(T.kapW[k % n]) > 1 / 900) k++; k %= n; if (pitArea(T.px[k], T.py[k])) continue;
      for (let lat = -hw + 0.8; lat <= hw - 0.8; lat += 1.0) {
        const corners = [[-0.25, -1.6], [0.25, -1.6], [0.25, 1.6], [-0.25, 1.6]].map(([dl, ds]) => { const l = lat + dl; return [T.px[k] + T.nx[k] * l + T.tx[k] * ds, 0.012 + roadZ(T, k, l), -(T.py[k] + T.ny[k] * l + T.ty[k] * ds)]; });
        const b0 = pos.length / 3; corners.forEach((c) => pos.push(...c)); idx.push(b0, b0 + 2, b0 + 1, b0, b0 + 3, b0 + 2);
      }
      crossings++;
    }
    if (pos.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, j) => (j % 3 === 1 ? 1 : 0)), 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2)); g.setIndex(idx); add(g, lineMat); }
    if (quality >= 2) {
      // lamp posts on the pavement, alternating sides every 32 m; heads glow at night
      const pole = new THREE.CylinderGeometry(0.07, 0.1, 7, 6).translate(0, 3.5, 0), arm = new THREE.CylinderGeometry(0.04, 0.04, 1.6, 5).rotateZ(Math.PI / 2).translate(0.75, 6.9, 0), head = new THREE.BoxGeometry(0.55, 0.16, 0.3).translate(1.45, 6.82, 0);
      const lampMat = new THREE.MeshStandardMaterial({ color: 0x2f3a34, metalness: 0.6, roughness: 0.45, emissive: night ? 0xffe2b0 : 0x000000 });
      const lg = mergeGeos([pole, arm, head]); const nPole = (pole.index ? pole.index.count : pole.attributes.position.count) + (arm.index ? arm.index.count : arm.attributes.position.count);
      if (night) { lampMat.onBeforeCompile = (sh) => { sh.vertexShader = 'attribute float aHead; varying float vHead;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vHead = aHead;'); sh.fragmentShader = 'varying float vHead;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vHead * 4.0;'); }; lg.setAttribute('aHead', new THREE.Float32BufferAttribute(Array.from({ length: lg.attributes.position.count }, (_, v) => (v >= nPole ? 1 : 0)), 1)); }
      const lampsM = new THREE.InstancedMesh(lg, lampMat, Math.ceil(n / 16) + 4);
      for (let i = 0, k = 0; i < n; i += 16, k++) {
        const side = k % 2 ? 1 : -1, off = ((side > 0 ? T.wallL : T.wallR)[i] + 2.6) * side, x = T.px[i] + T.nx[i] * off, y = T.py[i] + T.ny[i] * off;
        if (pitArea(x, y) || trackDistance(T, x, y, -1, 0, 1).d < Math.abs(off) - 0.5) continue;
        q4.setFromAxisAngle(UP, Math.atan2(-side * T.ny[i], -side * T.nx[i])); p4.set(x, hAt(x, y), -y); m4.compose(p4, q4, s4.set(1, 1, 1)); lampsM.setMatrixAt(lamps++, m4);
      }
      lampsM.count = lamps; lampsM.castShadow = quality >= 3; world.add(lampsM);
      // café tables under umbrellas in front of the cafés
      const umb = mergeGeos([new THREE.ConeGeometry(1.25, 0.5, 8, 1, true).translate(0, 2.35, 0), new THREE.CylinderGeometry(0.03, 0.03, 2.3, 4).translate(0, 1.15, 0), new THREE.CylinderGeometry(0.4, 0.4, 0.04, 8).translate(0, 0.74, 0), new THREE.CylinderGeometry(0.05, 0.05, 0.74, 4).translate(0, 0.37, 0)]);
      const um = new THREE.InstancedMesh(umb, new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide }), 400), ucol = ['#f3efe6', '#b3332d', '#f3efe6', '#2f5d46', '#e9dcc0'];
      for (const b of list) {
        if (b.gr !== F.CAFE || cafes > 390) continue;
        for (let t = -1; t <= 1; t++) {
          const lx = t * b.w * 0.28, lz = b.d / 2 + 2.0, c = Math.cos(b.hd), s2 = Math.sin(b.hd);
          const x = b.x + c * lx + s2 * lz, y = b.y + s2 * lx - c * lz;
          if (trackDistance(T, x, y, -1, 0, 1).d < hw + 3) continue;
          q4.setFromAxisAngle(UP, rng() * 6.28); p4.set(x, hAt(x, y), -y); m4.compose(p4, q4, s4.set(1, 1, 1)); um.setMatrixAt(cafes, m4); um.setColorAt(cafes++, cc.set(ucol[(rng() * ucol.length) | 0]));
        }
      }
      um.count = cafes; um.castShadow = quality >= 3; if (cafes) world.add(um);
    }
  }
  return { count: list.length, details: detail.length, lamps, cafes, crossings };
}

// trees built from painted foliage cards: normals point out from the crown centre,
// so the cards shade like a soft volume instead of flat planes
function treeAssets(kind) {
  if (GFX.trees && GFX.trees[kind]) return GFX.trees[kind];
  const rng = mulberry32(kind.length * 977), cards = [];
  const card = (w, h, pos, rot) => { const g = new THREE.PlaneGeometry(w, h); g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(rot)); g.translate(pos.x, pos.y, pos.z); return g; };
  let center = new THREE.Vector3(0, 8.5, 0), radii = new THREE.Vector3(4.4, 3.8, 4.4), trunk, tex = GFX.tex.foliage, trunkTex = null, keepNormals = false;
  if (kind === 'pine') {
    // a proper cone: twelve tiers of drooping branch cards, wide at the bottom and narrowing to a spire
    tex = GFX.tex.needles; center = new THREE.Vector3(0, 10, 0); radii = new THREE.Vector3(3.6, 8, 3.6);
    // (about as many cards as before: each see-through card costs fill time, and forests have thousands of trees)
    for (let t = 0; t < 9; t++) {
      const y = 2.8 + t * 1.8, r = 3.9 * Math.pow(1 - t / 9.5, 1.1) + 0.3;
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * Math.PI * 2 + t * 0.45 + rng() * 0.3;
        const p = new THREE.Vector3(Math.cos(a) * r * 0.5, y, Math.sin(a) * r * 0.5);
        cards.push(card(r * 1.25, r * 0.9, p, new THREE.Euler(0.6 + rng() * 0.2, -a + Math.PI / 2, 0, 'YXZ')));
      }
    }
    cards.push(card(1.0, 2.4, new THREE.Vector3(0, 19.4, 0), new THREE.Euler(0, 0, 0)), card(1.0, 2.4, new THREE.Vector3(0, 19.4, 0), new THREE.Euler(0, Math.PI / 2, 0)));
    trunk = new THREE.CylinderGeometry(0.18, 0.42, 18, 7).translate(0, 9, 0);
  } else if (kind === 'palm') {
    // fronds arch out and droop from the crown; each is folded along its midrib (a shallow V) so it catches light
    tex = GFX.tex.frond; trunkTex = GFX.tex.palmBark; keepNormals = true; center = new THREE.Vector3(0, 10, 0); radii = new THREE.Vector3(4, 1.5, 4);
    const top = 10.3;
    const frond = (yaw, len, rise, droop) => {
      const g = new THREE.PlaneGeometry(len, 1.25, 7, 2).translate(len / 2, 0, 0), p = g.attributes.position, nr = g.attributes.normal;
      for (let v = 0; v < p.count; v++) {
        const x = p.getX(v), u = x / len, side = p.getY(v); // side: -0.625..0.625 across the frond
        const y = rise * u * 2.2 - droop * u * u * len * 0.32 + Math.abs(side) * 0.28; // arch up then droop; V-fold
        p.setXYZ(v, x, y, side * (1 - u * 0.75));
        nr.setXYZ(v, -0.25 * Math.sign(side || 1) * 0.6, 0.9, 0);
      }
      g.rotateY(yaw); g.translate(0, top, 0); return g;
    };
    for (let k = 0; k < 15; k++) cards.push(frond((k / 15) * Math.PI * 2 + rng() * 0.25, 4.2 + rng() * 1.4, 0.35 + rng() * 0.3, 0.9 + rng() * 0.5));
    for (let k = 0; k < 4; k++) cards.push(frond((k / 4) * Math.PI * 2 + 0.4, 2.6, 1.3, 0.2)); // young fronds, near upright
    trunk = new THREE.CylinderGeometry(0.2, 0.3, 10.6, 9, 6).translate(0, 5.3, 0);
    { const p = trunk.attributes.position; for (let v = 0; v < p.count; v++) { const y = p.getY(v); p.setX(v, p.getX(v) + 0.012 * y * y); } } // a gentle lean, the crown sits over it
    for (const c of cards) c.translate(0.012 * top * top, 0, 0);
  } else {
    // broadleaf: leaf cards gathered in five or six clusters round the crown, so the outline is lumpy, not a ball
    const clusters = [];
    for (let c = 0; c < 5; c++) { const u = rng() * 1.4 - 0.5, a = rng() * Math.PI * 2; clusters.push(new THREE.Vector3(Math.cos(a) * radii.x * 0.45, center.y + u * radii.y * 0.6, Math.sin(a) * radii.z * 0.45)); }
    clusters.push(new THREE.Vector3(0, center.y + radii.y * 0.45, 0));
    for (const cl of clusters) for (let k = 0; k < 6; k++) { // 36 cards, as before
      const p = cl.clone().add(new THREE.Vector3((rng() - 0.5) * 2.6, (rng() - 0.5) * 2.0, (rng() - 0.5) * 2.6));
      cards.push(card(2.8 + rng() * 1.1, 2.8 + rng() * 1.1, p, new THREE.Euler(rng() * 6.28, rng() * 6.28, rng() * 6.28)));
    }
    trunk = mergeGeos([new THREE.CylinderGeometry(0.22, 0.42, 6.5, 7).translate(0, 3.25, 0), new THREE.CylinderGeometry(0.06, 0.14, 3.2, 5).rotateZ(0.7).translate(0.9, 6.2, 0), new THREE.CylinderGeometry(0.06, 0.14, 3, 5).rotateZ(-0.6).translate(-0.8, 6.3, 0.2)]);
  }
  const crown = mergeGeos(cards);
  if (!keepNormals) {
    const p = crown.attributes.position, nr = crown.attributes.normal, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.set(p.getX(i) - center.x, (p.getY(i) - center.y) * (kind === 'pine' ? 0.25 : 1), p.getZ(i) - center.z).divide(radii);
      v.y += 0.35; v.normalize(); nr.setXYZ(i, v.x, v.y, v.z);
    }
  }
  const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: kind === 'palm' ? 0.4 : 0.32, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.95, envMapIntensity: 0.3 }); // leaves reflect little sky (no blue sheen on the tops)
  windify(mat, kind === 'pine' ? 0.05 : kind === 'palm' ? 0.05 : 0.09, 3, { translucent: kind === 'pine' ? 0.25 : 0.55, lean: kind === 'palm', noFlip: true });
  const barkMat = trunkTex ? new THREE.MeshStandardMaterial({ map: trunkTex, roughness: 1 }) : null;
  if (barkMat) windify(barkMat, 0, 3, { lean: true });
  GFX.trees = GFX.trees || {};
  return (GFX.trees[kind] = { crown, trunk, mat, barkMat });
}
// distant trees: a picture of each kind (drawn once from the real 3D tree, colours only, see-through around it) on a
// quad that turns about its own upright to face the camera; all kinds in one image, one draw call
function treeImpostors() {
  if (GFX.treeImp) return GFX.treeImp;
  const kinds = ['broad', 'pine', 'palm'], CW = 256, CH = 256, r = App.renderer;
  const rt = new THREE.WebGLRenderTarget(CW * 3, CH, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const sc = new THREE.Scene(), cam = new THREE.OrthographicCamera(-6, 6, 22, -2, -50, 50); cam.position.set(0, 0, 10); cam.lookAt(0, 0, 0);
  const prevT = r.getRenderTarget(), prevC = r.getClearColor(new THREE.Color()), prevA = r.getClearAlpha();
  const size = {};
  r.setRenderTarget(rt); r.setClearColor(0x405030, 0); r.clear(); // transparent round the trees
  kinds.forEach((kind, k) => {
    const A = treeAssets(kind);
    const crown = new THREE.Mesh(A.crown, new THREE.MeshBasicMaterial({ map: A.mat.map, alphaTest: 0.4, side: THREE.DoubleSide }));
    const trunk = new THREE.Mesh(A.trunk, new THREE.MeshBasicMaterial({ map: (A.barkMat || {}).map || GFX.tex.bark, color: 0x9a8a78 }));
    sc.clear(); sc.add(crown, trunk);
    A.crown.computeBoundingBox(); const bb = A.crown.boundingBox, top = bb.max.y + 0.5, half = Math.max(bb.max.x, -bb.min.x, bb.max.z, -bb.min.z) + 0.5;
    cam.left = -half; cam.right = half; cam.top = top; cam.bottom = 0; cam.updateProjectionMatrix(); size[kind] = { w: half * 2, h: top };
    // the render target's own viewport (in its pixels, whatever the screen's pixel ratio)
    rt.viewport.set(k * CW, 0, CW, CH); rt.scissor.set(k * CW, 0, CW, CH); rt.scissorTest = true; r.setRenderTarget(rt); r.render(sc, cam);
    crown.material.dispose(); trunk.material.dispose();
  });
  rt.viewport.set(0, 0, CW * 3, CH); rt.scissorTest = false;
  r.setRenderTarget(prevT); r.setClearColor(prevC, prevA);
  GFX.tex.treeImp = rt.texture; // kept between circuits (not disposed with the scene)
  return (GFX.treeImp = { tex: rt.texture, kinds, size });
}
function treeBillboards(list) {
  const I = treeImpostors(), quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  // simple lighting, no shadows: they are far away (on phones the same finish as the 3D trees, which they stand in for)
  const mat = PHONE_GFX ? new THREE.MeshStandardMaterial({ map: I.tex, alphaTest: 0.32, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.95, envMapIntensity: 0.3 }) : new THREE.MeshLambertMaterial({ map: I.tex, alphaTest: 0.45, side: THREE.DoubleSide });
  mat.userData.swap = { value: new THREE.Vector4(0, 0, 0, 0) }; // (x, z, distance: inside it, the trees that have a 3D version stand aside for it; see treeSwap)
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSwap = mat.userData.swap;
    sh.vertexShader = 'attribute float aCell; uniform vec4 uSwap;\n' + sh.vertexShader
      .replace('#include <uv_vertex>', '#include <uv_vertex>\n vMapUv = vec2((uv.x + mod(aCell, 4.0)) / 3.0, uv.y);')
      .replace('#include <project_vertex>', `
        vec3 ip = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 toCam = cameraPosition - ip; toCam.y = 0.0; toCam = normalize(toCam + vec3(1e-4, 0.0, 0.0));
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec3 wp = ip + right * position.x * length(instanceMatrix[0].xyz) + vec3(0.0, position.y * length(instanceMatrix[1].xyz), 0.0);
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        if (aCell > 3.5 && distance(ip.xz, uSwap.xy) < uSwap.z) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vNormal = normalize((viewMatrix * vec4(normalize(${PHONE_GFX ? 'right * (uv.x - 0.5) * 2.4 + toCam * 0.55 + vec3(0.0, (uv.y - 0.55) * 1.8 + 0.35, 0.0)' : 'toCam + vec3(0.0, 0.8, 0.0)'}), 0.0)).xyz);`);
    // phones: these stand next to 3D trees of the same kind, so they are lit like them: round (not flat), with the sun
    // shining through the leaves and the soft light of the sky
    if (PHONE_GFX) sh.fragmentShader = sh.fragmentShader
      .replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;'))
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
        reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * max(0.0, -dot(normal, directionalLights[0].direction)) * 0.55 * vec3(0.95, 1.05, 0.7);
        // the leaves at the back of a real crown show through its gaps, and the sun is on them when it isn't on the front
        reflectedLight.directDiffuse += directionalLights[0].color * (diffuseColor.rgb * 0.2 + 0.006);
      #endif`);
  };
  mat.customProgramCacheKey = () => 'treeBillboard' + (PHONE_GFX ? '3' : '');
  const inst = new THREE.InstancedMesh(quad, mat, list.length), cell = new Float32Array(list.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
  list.forEach((t, k) => {
    const sz = I.size[t.kind]; p.set(t.x, t.y, t.z); s.set(sz.w * t.sxz, sz.h * t.sy, 1); m4.compose(p, q, s); inst.setMatrixAt(k, m4);
    inst.setColorAt(k, t.col); cell[k] = I.kinds.indexOf(t.kind) + (t.swap ? 4 : 0);
  });
  quad.setAttribute('aCell', new THREE.InstancedBufferAttribute(cell, 1));
  inst.frustumCulled = false; inst.receiveShadow = false;
  return inst;
}
// phones: a tree near the track is 3D only while it is near the camera; further away it is the same flat picture as the
// distant trees (each real tree is about 140 triangles of overlapping see-through leaves). TreeLod.update, once a frame,
// refills the 3D sets with the trees in range whenever the camera has moved a few metres
function treeSwap(kind, crown, trunk, n, far) {
  const L = (GFX.treeLod = GFX.treeLod || { sets: [], bb: null, x: 1e9, z: 1e9, d: 0 }), M = crown.instanceMatrix.array.slice(0, n * 16), C = crown.instanceColor.array.slice(0, n * 3);
  for (let i = 0; i < n; i++) far.push({ kind, x: M[i * 16 + 12], y: M[i * 16 + 13], z: M[i * 16 + 14], sxz: Math.hypot(M[i * 16], M[i * 16 + 1], M[i * 16 + 2]), sy: Math.hypot(M[i * 16 + 4], M[i * 16 + 5], M[i * 16 + 6]), col: new THREE.Color(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]), swap: true });
  for (const o of [crown, trunk]) { o.frustumCulled = false; o.userData.dynamic = o.userData.heavy = true; o.instanceMatrix.setUsage(THREE.DynamicDrawUsage); }
  crown.instanceColor.setUsage(THREE.DynamicDrawUsage); L.sets.push({ crown, trunk, M, C, n });
}
const TreeLod = {
  update(cam, height) {
    const L = GFX.treeLod; if (!L || !L.bb) return;
    // the distance where a 20 m tree is about 70 pixels tall (further with a long lens): about 130 m on a phone
    const e = cam.matrixWorld.elements, x = e[12], z = e[14], d = clamp((20 * height) / (2 * Math.tan((cam.fov * Math.PI) / 360)) / 70, 110, 1500);
    if ((x - L.x) ** 2 + (z - L.z) ** 2 < 49 && Math.abs(d - L.d) < L.d * 0.08) return;
    L.x = x; L.z = z; L.d = d; L.bb.material.userData.swap.value.set(x, z, d, 0); const d2 = d * d;
    for (const S of L.sets) {
      const { M, C, n, crown, trunk } = S, A = crown.instanceMatrix.array, B = trunk.instanceMatrix.array, K = crown.instanceColor.array; let k = 0;
      for (let i = 0; i < n; i++) {
        const o = i * 16; if ((M[o + 12] - x) ** 2 + (M[o + 14] - z) ** 2 >= d2) continue;
        for (let j = 0; j < 16; j++) A[k * 16 + j] = B[k * 16 + j] = M[o + j]; for (let j = 0; j < 3; j++) K[k * 3 + j] = C[i * 3 + j]; k++;
      }
      crown.count = trunk.count = k; crown.visible = trunk.visible = k > 0;
      for (const a of [crown.instanceMatrix, trunk.instanceMatrix, crown.instanceColor]) { a.clearUpdateRanges(); a.addUpdateRange(0, k * a.itemSize); a.needsUpdate = true; }
    }
  },
};
// gentle wind sway, stronger with height above the ground. Options: translucent (light through the leaves: a leaf
// with the sun behind it glows instead of going black) and lean (palms: each one leans its own way, from a hash of
// its position, so no two stand alike; the trunk and its crown use the same hash)
function windify(mat, amp, y0, o = {}) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = GFX.wind;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 ip = instanceMatrix[3].xyz;
      #else
        vec3 ip = vec3(0.0);
      #endif
      float hgt = max(0.0, position.y - ${y0.toFixed(2)});
      float ph = uTime * 1.7 + ip.x * 0.045 + ip.z * 0.061;
      transformed.x += (sin(ph) + 0.4 * sin(ph * 2.7)) * ${amp.toFixed(3)} * hgt;
      transformed.z += cos(ph * 0.8) * ${(amp * 0.6).toFixed(3)} * hgt;
      ${o.lean ? `{ float hl = fract(sin(dot(ip.xz, vec2(12.9898, 78.233))) * 43758.5453), la = hl * 6.2832, k = (hl - 0.3) * 0.016 * position.y * position.y;
        transformed.xz += vec2(cos(la), sin(la)) * k; }` : ''}`);
    // see-through cards (grass blades, leaves) carry made-up normals (straight up, or out from the crown): the back of a
    // card must keep them. Flipped as three does for two-sided faces, every card seen from behind was lit from below and
    // drew nearly black (the dark blocks in the grass, the black pines)
    if (o.noFlip) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', THREE.ShaderChunk.normal_fragment_begin.replace('float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;'));
    if (o.translucent) sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
        { float through = max(0.0, -dot(normal, directionalLights[0].direction));
          reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * through * ${o.translucent.toFixed(2)} * vec3(0.95, 1.05, 0.7); }
      #endif`);
  };
  mat.customProgramCacheKey = () => 'wind' + amp + y0 + (o.translucent || 0) + (o.lean ? 1 : 0) + (o.noFlip ? 'n' : '');
}
function flagMaterial(team) {
  const tex = canvasTex(128, 80, (g, w, h) => { g.fillStyle = team.c1; g.fillRect(0, 0, w, h); g.fillStyle = team.c2; g.fillRect(0, h * 0.62, w, h * 0.2); g.fillStyle = '#fff'; g.font = '800 22px "Saira Condensed", Arial'; g.textAlign = 'center'; g.fillText(team.name.split(' ')[0].toUpperCase(), w / 2, h * 0.45); });
  const m = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.8 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = GFX.wind;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      float fx = position.x + 0.9;
      transformed.z += sin(fx * 3.2 - uTime * 6.0) * 0.12 * fx;
      transformed.y -= fx * fx * 0.04;`);
  };
  return m;
}

// ---- sky ----------------------------------------------------------------------
function buildSky(themeKey, sunDir) {
  const th = THEMES[themeKey], night = th.time === 'night', group = new THREE.Group();
  if (!night) {
    // a painted sky with exact colours: deep blue overhead, pale blue at the horizon, a warm glow round the sun.
    // (The physical Sky model is so bright that tone mapping washed it out to grey-white.)
    const oc = th.time === 'overcast', dusk = th.time === 'sunset';
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, toneMapped: false, fog: false,
      uniforms: {
        zen: { value: new THREE.Color(oc ? '#8e98a4' : dusk ? '#3b5584' : '#2a63b8') },
        mid: { value: new THREE.Color(oc ? '#b4bcc6' : dusk ? '#c88a74' : '#5b95d8') },
        hor: { value: new THREE.Color(oc ? '#cfd4da' : dusk ? '#f6b06a' : '#b9d6ef') },
        sun: { value: sunDir.clone().normalize() }, glow: { value: new THREE.Color(oc ? '#e6e6e2' : dusk ? '#ffb060' : '#fff6dc') }, k: { value: oc ? 0.25 : 1 },
      },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `varying vec3 vD; uniform vec3 zen, mid, hor, glow, sun; uniform float k;
        void main(){ vec3 d = normalize(vD); float h = clamp(d.y, 0., 1.);
          vec3 c = mix(hor, mid, smoothstep(0.0, 0.22, h)); c = mix(c, zen, smoothstep(0.18, 0.85, h));
          if (d.y < 0.) c = hor * 0.92;
          float a = max(dot(d, sun), 0.);
          c += glow * (pow(a, 8.) * 0.35 + pow(a, 64.) * 0.6) * k;     // broad glow and a tighter halo
          c = mix(c, vec3(1.0, 0.98, 0.9), smoothstep(0.9992, 0.9997, a) * k); // the sun disc
          gl_FragColor = vec4(c, 1.); }`,
    });
    group.add(new THREE.Mesh(new THREE.SphereGeometry(18000, 48, 24), mat));
  } else {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { top: { value: new THREE.Color('#03060f') }, hor: { value: new THREE.Color('#2a2238') } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `varying vec3 vD; uniform vec3 top, hor; float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
        void main(){ vec3 d = normalize(vD); vec3 c = mix(hor, top, pow(clamp(d.y,0.,1.), 0.4));
          vec2 g = floor(d.xz/(d.y+0.35)*320.); c += vec3(step(0.9975, h(g)) * clamp(d.y*4.,0.,1.))*0.9;
          gl_FragColor = vec4(c, 1.); }`,
    });
    group.add(new THREE.Mesh(new THREE.SphereGeometry(18000, 32, 16), mat));
  }
  const cloudMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.BackSide, toneMapped: false, fog: false,
    uniforms: { sunDir: { value: sunDir.clone() }, cover: { value: th.time === 'overcast' ? 0.42 : night ? 0.62 : 0.6 }, bright: { value: night ? 0.06 : 0.92 }, t: { value: 0 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec3 vD; uniform vec3 sunDir; uniform float cover, bright, t;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
      float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
      float fbm(vec2 p){ float a=0., m=0.5; for(int i=0;i<6;i++){ a+=m*noise(p); p*=2.03; m*=0.5; } return a; }
      void main(){ vec3 d = normalize(vD); if (d.y < 0.005) discard;
        vec2 uv = d.xz / (d.y + 0.1) * 1.3 + vec2(t*0.003, 0.);
        float n = fbm(uv); float c = smoothstep(cover, cover + 0.25, n);
        float sh2 = fbm(uv + normalize(sunDir.xz + 1e-4)*0.08);
        float lit = clamp((n - sh2) * 4. + 0.55, 0.25, 1.0);
        float sunGlow = pow(max(dot(d, normalize(sunDir)), 0.), 6.);
        vec3 col = mix(vec3(0.66,0.71,0.80), vec3(1.0,0.99,0.97), lit) * (bright + sunGlow * bright); // white tops, soft blue-grey undersides
        gl_FragColor = vec4(col, c * smoothstep(0.005, 0.18, d.y) * 0.95); }`,
  });
  group.children[0].renderOrder = 6; // behind everything solid: drawn last of all, only where nothing covers it
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(15000, 48, 24), cloudMat); clouds.renderOrder = -1;
  group.add(clouds); group.userData.clouds = cloudMat;
  return group;
}

// decode a bundled EXR; the sun direction is taken from its brightest texel
// the installed app ships these as files (a/....exr, fetched once and kept offline); the single-file build has them inline
const HDRI_BUF = {};
function hdriIsFile(name) { return typeof HDRI !== 'undefined' && /^a\//.test(HDRI[name] || ''); }
function preloadHDRI() {
  if (typeof HDRI === 'undefined') return Promise.resolve();
  return Promise.all(Object.keys(HDRI).filter(hdriIsFile).map((k) => fetch(HDRI[k]).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => { if (b) HDRI_BUF[k] = b; }).catch(() => {})));
}
function loadHDRI(name) {
  let buffer;
  if (hdriIsFile(name)) buffer = HDRI_BUF[name] || HDRI_BUF[Object.keys(HDRI_BUF)[0]];
  else { const bin = atob(HDRI[name]), buf = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i); buffer = buf.buffer; }
  if (!buffer) { // offline before the first download finished: a plain sky light so the game still runs
    const w = 8, h = 4, data = new Float32Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, k = 0.4 + 0.5 * (y / (h - 1)); data[i] = 0.6 * k; data[i + 1] = 0.7 * k; data[i + 2] = 0.9 * k; data[i + 3] = 1; }
    const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType); tex.mapping = THREE.EquirectangularReflectionMapping; tex.needsUpdate = true;
    return { tex, sunDir: new THREE.Vector3(0.4, 0.6, 0.3).normalize(), peak: 1 };
  }
  const loader = new EXRLoader(); loader.setDataType(THREE.FloatType);
  const d = loader.parse(buffer);
  const tex = new THREE.DataTexture(d.data, d.width, d.height, d.format, d.type);
  tex.colorSpace = THREE.LinearSRGBColorSpace; tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.flipY = false; tex.needsUpdate = true;
  const ch = d.format === THREE.RGBAFormat ? 4 : 3;
  let best = -1, bi = 0;
  for (let i = 0; i < d.width * d.height; i++) { const L = d.data[i * ch] + d.data[i * ch + 1] + d.data[i * ch + 2]; if (L > best) { best = L; bi = i; } }
  // the directional light supplies the sun, so cap the HDRI's sun hotspot to avoid blown highlights
  for (let i = 0; i < d.data.length; i++) if (d.data[i] > 6) d.data[i] = 6;
  tex.needsUpdate = true;
  const u = ((bi % d.width) + 0.5) / d.width, v = (Math.floor(bi / d.width) + 0.5) / d.height;
  // three's equirect lookup: u = atan(z, x)/2pi + 0.5, v = asin(y)/pi + 0.5
  const phi = (u - 0.5) * Math.PI * 2; let lat = (v - 0.5) * Math.PI;
  if (lat < 0) lat = -lat; // row order differs between EXR writers; the sun is always above the horizon
  const sunDir = new THREE.Vector3(Math.cos(lat) * Math.cos(phi), Math.sin(lat), Math.cos(lat) * Math.sin(phi)).normalize();
  return { tex, sunDir, peak: best };
}

// ---- car model ------------------------------------------------------------------
// smooth loft: key sections interpolated with Catmull-Rom; cross-sections are
// superellipses with separate top/bottom exponents. Key: [x, zc, w, yTop, yBot, eTop, eBot]
function loft(keys, rings = 48, segs = 28) {
  const K = keys.length, X0 = keys[0][0], X1 = keys[K - 1][0];
  const cr = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
  const g2 = (j) => keys[clamp(j, 0, K - 1)];
  const sample = (u) => { const f = u * (K - 1), i = Math.min(K - 2, Math.floor(f)), t = f - i; const out = []; for (let c = 0; c < 7; c++) out.push(cr(g2(i - 1)[c], g2(i)[c], g2(i + 1)[c], g2(i + 2)[c], t)); return out; };
  const pos = [], uv = [], idx = [];
  for (let r = 0; r <= rings; r++) {
    const [x, zc, w, yT, yB, eT, eB] = sample(r / rings), yc = (yT + yB) / 2, hh = Math.max(0.001, (yT - yB) / 2);
    for (let j = 0; j <= segs; j++) {
      const t = (j / segs) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), e = s >= 0 ? eT : eB;
      pos.push(x, yc + hh * Math.sign(s) * Math.pow(Math.abs(s), 2 / e), zc + Math.max(0.001, w) * Math.sign(c) * Math.pow(Math.abs(c), 2 / e));
      uv.push((X0 - x) / (X0 - X1), j / segs);
    }
  }
  const R = segs + 1;
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) { const a = i * R + j, bb = a + R; idx.push(a, bb, a + 1, a + 1, bb, bb + 1); }
  for (const [ri, flip] of [[0, true], [rings, false]]) {
    const [x, zc, , yT, yB] = sample(ri / rings), c = pos.length / 3; pos.push(x, (yT + yB) / 2, zc); uv.push(ri ? 1 : 0, 0.5);
    for (let j = 0; j < segs; j++) { const a = ri * R + j; flip ? idx.push(c, a + 1, a) : idx.push(c, a, a + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
function mergeGeos(list) {
  let total = 0;
  const parts = list.map((g) => { const ng = g.index ? g.toNonIndexed() : g; if (!ng.attributes.normal) ng.computeVertexNormals(); total += ng.attributes.position.count; return ng; });
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2);
  let o = 0;
  parts.forEach((g) => { pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); if (g.attributes.uv) uv.set(g.attributes.uv.array, o * 2); o += g.attributes.position.count; });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.BufferAttribute(nor, 3)); out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}
const box = (sx, sy, sz, x, y, z, rx = 0, ry = 0, rz = 0) => new THREE.BoxGeometry(sx, sy, sz).applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z));
const strut = (a, b, r = 0.022, flat = 0.4) => {
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), len = va.distanceTo(vb);
  const g = new THREE.CylinderGeometry(r, r, len, 10); g.scale(1, 1, flat);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize()));
  const m = va.clone().add(vb).multiplyScalar(0.5); g.translate(m.x, m.y, m.z); return g;
};
// inverted airfoil (NACA-style) extruded across the span; chord runs back from the leading edge.
// opts.tipRise lifts the element toward the tips (front wings sweep up to the endplates),
// opts.tipAoA adds twist at the tips.
function wingElement(chord, thick, span, x, y, aoaDeg, opts = {}) {
  const { camber = -0.05, tipRise = 0, tipAoA = 0, steps = 1 } = opts;
  const sh = new THREE.Shape(), N = 16, up = [], lo = [];
  for (let i = 0; i <= N; i++) {
    const t = (1 - Math.cos((i / N) * Math.PI)) / 2;
    const yt = 5 * thick * (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4), yc = camber * 4 * t * (1 - t);
    up.push([-t * chord, (yc + yt) * chord]); lo.push([-t * chord, (yc - yt) * chord]);
  }
  sh.moveTo(up[0][0], up[0][1]); up.slice(1).forEach((p) => sh.lineTo(p[0], p[1])); lo.reverse().slice(1, -1).forEach((p) => sh.lineTo(p[0], p[1]));
  const g = new THREE.ExtrudeGeometry(sh, { depth: span, bevelEnabled: false, curveSegments: 4, steps: tipRise || tipAoA ? Math.max(steps, 24) : 1 });
  g.translate(0, 0, -span / 2);
  if (tipRise || tipAoA) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const zn = Math.abs(p.getZ(i)) / (span / 2), px = p.getX(i);
      p.setY(i, p.getY(i) + tipRise * zn ** 3 + -px * Math.tan((tipAoA * Math.PI / 180) * zn * zn));
    }
    g.computeVertexNormals();
  }
  g.rotateZ((-aoaDeg * Math.PI) / 180); g.translate(x, y, 0);
  return g;
}
const plate = (pts, thick, z) => { const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]); pts.slice(1).forEach((p) => s.lineTo(p[0], p[1])); const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false }); g.translate(0, 0, z - thick / 2); return g; };
// smooth plate outline from a few control points
const smoothPlate = (pts, thick, z, n = 40) => {
  const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], 0)), true, 'centripetal');
  return plate(c.getPoints(n).map((v) => [v.x, v.y]), thick, z);
};
const rotY = (g, a, cx, cz) => g.translate(-cx, 0, -cz).rotateY(a).translate(cx, 0, cz);
// sweep an elliptical section (half-width a across, half-height b up) along a curve
function sweep(curve, n, a, b, segs = 14) {
  const pos = [], idx = [], UPV = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i <= n; i++) {
    const t = i / n, p = curve.getPointAt(t), T = curve.getTangentAt(t);
    let side = new THREE.Vector3().crossVectors(T, UPV); if (side.lengthSq() < 1e-4) side.set(0, 0, 1); side.normalize();
    const up = new THREE.Vector3().crossVectors(side, T).normalize();
    for (let j = 0; j <= segs; j++) { const th = (j / segs) * Math.PI * 2; pos.push(p.x + side.x * Math.cos(th) * a + up.x * Math.sin(th) * b, p.y + side.y * Math.cos(th) * a + up.y * Math.sin(th) * b, p.z + side.z * Math.cos(th) * a + up.z * Math.sin(th) * b); }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < segs; j++) { const q = i * (segs + 1) + j, r = q + segs + 1; idx.push(q, q + 1, r, q + 1, r + 1, r); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
// wing uvs for printed logos: u runs across the span (left to right seen from behind), v from trailing to leading edge
function spanUV(g) {
  g.computeBoundingBox(); const b = g.boundingBox, p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { uv[i * 2] = (p.getZ(i) - b.min.z) / (b.max.z - b.min.z); uv[i * 2 + 1] = (p.getX(i) - b.min.x) / (b.max.x - b.min.x); }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g;
}

// 2026-regulation car: 3.4 m wheelbase, 1.9 m wide, no wheel covers, narrower
// tyres on 18" rims, 3-element front wing on a low nose, no beam wing.
function makeCarGeometries() {
  const G2 = {};
  G2.body = loft([
    [2.7, 0, 0.045, 0.255, 0.19, 2.2, 2.2], [2.52, 0, 0.08, 0.31, 0.175, 2.4, 2.6], [2.2, 0, 0.125, 0.4, 0.155, 2.5, 3], [1.85, 0, 0.175, 0.5, 0.13, 2.6, 3.5],
    [1.45, 0, 0.24, 0.585, 0.1, 2.7, 4], [1.0, 0, 0.305, 0.65, 0.075, 2.8, 4.5], [0.6, 0, 0.355, 0.685, 0.065, 2.8, 5], [0.2, 0, 0.39, 0.695, 0.06, 2.8, 5],
    [-0.15, 0, 0.4, 0.73, 0.06, 2.6, 5], [-0.42, 0, 0.35, 0.98, 0.06, 1.9, 5], [-0.72, 0, 0.29, 0.94, 0.07, 1.9, 5], [-1.05, 0, 0.23, 0.84, 0.08, 1.9, 4.5],
    [-1.4, 0, 0.17, 0.7, 0.1, 2, 4], [-1.75, 0, 0.12, 0.56, 0.13, 2.2, 3.5], [-2.05, 0, 0.085, 0.48, 0.18, 2.4, 3], [-2.28, 0, 0.06, 0.44, 0.26, 2.4, 2.4],
  ], 72, 36);
  // downwash sidepods: high flat shoulder, deep undercut beneath the letterbox inlet, steep ramp to the floor
  const pod = (s) => loft([
    [0.97, 0.47 * s, 0.05, 0.6, 0.4, 2.4, 2.4], [0.88, 0.52 * s, 0.16, 0.63, 0.33, 3.2, 1.3], [0.55, 0.555 * s, 0.22, 0.625, 0.2, 3.4, 1.2], [0.1, 0.54 * s, 0.215, 0.575, 0.15, 3.2, 1.3],
    [-0.4, 0.48 * s, 0.18, 0.46, 0.12, 2.8, 1.6], [-0.85, 0.4 * s, 0.13, 0.34, 0.11, 2.4, 2], [-1.25, 0.32 * s, 0.075, 0.25, 0.12, 2.2, 2.2], [-1.55, 0.26 * s, 0.03, 0.2, 0.15, 2.2, 2.2],
  ], 56, 32);
  G2.pods = mergeGeos([pod(1), pod(-1)]);
  { const uv = G2.pods.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, 0.06 + uv.getX(i) * 0.94); } // keep the nose-tip band off the sidepod inlets
  G2.fin = smoothPlate([[-0.6, 0.97], [-1.3, 0.93], [-1.95, 0.86], [-2.08, 0.6], [-1.6, 0.66], [-1.0, 0.82]], 0.008, 0, 50);
  const carbon = [];
  // floor: 150 mm narrower than before, with edge wings, forward fences, plank and a smaller diffuser
  const fs = new THREE.Shape(); [[1.3, 0.2], [1.05, 0.5], [0.72, 0.72], [-1.35, 0.72], [-1.62, 0.55], [-1.68, -0.55], [-1.35, -0.72], [0.72, -0.72], [1.05, -0.5], [1.3, -0.2]].forEach((p, i) => (i ? fs.lineTo(p[0], p[1]) : fs.moveTo(p[0], p[1])));
  const floor = new THREE.ExtrudeGeometry(fs, { depth: 0.022, bevelEnabled: false }); floor.rotateX(Math.PI / 2); floor.translate(0, 0.07, 0); carbon.push(floor);
  carbon.push(box(2.3, 0.012, 0.3, -0.25, 0.04, 0));
  for (const s of [1, -1]) {
    carbon.push(box(1.95, 0.05, 0.012, -0.32, 0.085, 0.72 * s));
    carbon.push(box(1.7, 0.01, 0.07, -0.35, 0.115, 0.69 * s, 0.25 * s));                     // floor edge wing
    for (let k = 0; k < 7; k++) carbon.push(box(0.012, 0.045, 0.06, 0.35 - k * 0.24, 0.1, 0.7 * s));  // edge-wing supports
    for (let k = 0; k < 4; k++) carbon.push(rotY(box(0.16, 0.035, 0.008, -0.55 - k * 0.2, 0.1, 0.62 * s), 0.35 * s, -0.55 - k * 0.2, 0.62 * s)); // floor-edge scroll vanes
    carbon.push(strut([0.15, 0.09, 0.71 * s], [0.25, 0.3, 0.55 * s], 0.006, 1));             // floor stay
    for (const z of [0.18, 0.3, 0.42]) carbon.push(rotY(box(0.45, 0.15, 0.01, 1.05, 0.13, z * s), 0.12 * s, 1.05, z * s)); // forward floor fences
    carbon.push(box(0.55, 0.012, 0.42, -1.92, 0.19, 0.24 * s, 0, 0, 0.42));                   // diffuser ramp
    for (const z of [0.05, 0.25, 0.45]) carbon.push(box(0.5, 0.17, 0.01, -1.9, 0.16, z * s, 0, 0, 0.42)); // strakes
    // in-washing wheel wake boards ahead of the sidepods
    carbon.push(rotY(smoothPlate([[1.32, 0.08], [1.34, 0.3], [1.22, 0.42], [1.02, 0.4], [0.98, 0.12]], 0.01, 0.63 * s, 24), -0.14 * s, 1.15, 0.63 * s));
  }
  // front wing: fixed mainplane, endplates, footplates, nose pylons
  G2.fwMain = spanUV(wingElement(0.42, 0.1, 1.76, 3.02, 0.085, 2, { tipRise: 0.05 }));
  G2.fwFlap3 = spanUV(wingElement(0.1, 0.09, 1.6, 2.4, 0.285, 36, { tipRise: 0.05, tipAoA: 8 }));
  for (const s of [1, -1]) {
    (G2.fwEnd = G2.fwEnd || {})[s] = plate([[3.03, 0.05], [3.03, 0.19], [2.98, 0.26], [2.88, 0.31], [2.62, 0.34], [2.44, 0.33], [2.36, 0.27], [2.35, 0.16], [2.4, 0.05]], 0.012, 0.89 * s);
    carbon.push(box(0.55, 0.01, 0.1, 2.72, 0.05, 0.85 * s));
    carbon.push(smoothPlate([[2.78, 0.1], [2.74, 0.24], [2.58, 0.27], [2.55, 0.12]], 0.01, 0.075 * s, 16));
  }
  // suspension: front push-rod, rear pull-rod, streamlined members
  for (const s of [1, -1]) {
    const zf = 0.72 * s, zr = 0.72 * s;
    carbon.push(strut([1.95, 0.42, 0.17 * s], [1.7, 0.43, zf]), strut([1.45, 0.45, 0.2 * s], [1.7, 0.43, zf]));
    carbon.push(strut([1.95, 0.2, 0.16 * s], [1.72, 0.24, zf]), strut([1.4, 0.2, 0.2 * s], [1.72, 0.24, zf]));
    carbon.push(strut([1.72, 0.25, 0.68 * s], [1.55, 0.55, 0.22 * s], 0.016, 0.8), strut([1.84, 0.33, 0.18 * s], [1.72, 0.32, zf], 0.014, 0.6));
    carbon.push(strut([-1.5, 0.43, 0.22 * s], [-1.7, 0.44, zr]), strut([-1.95, 0.43, 0.14 * s], [-1.7, 0.44, zr]));
    carbon.push(strut([-1.48, 0.2, 0.22 * s], [-1.7, 0.22, zr]), strut([-1.95, 0.22, 0.14 * s], [-1.7, 0.22, zr]));
    carbon.push(strut([-1.7, 0.42, 0.66 * s], [-1.75, 0.18, 0.2 * s], 0.016, 0.8));
    // brake ducts / drums (static, inside the rims)
    carbon.push(new THREE.CylinderGeometry(0.175, 0.175, 0.14, 24).rotateX(Math.PI / 2).translate(1.7, 0.3525, 0.6 * s));
    carbon.push(new THREE.CylinderGeometry(0.175, 0.175, 0.16, 24).rotateX(Math.PI / 2).translate(-1.7, 0.355, 0.58 * s));
    carbon.push(box(0.1, 0.07, 0.035, 1.86, 0.3, 0.6 * s, 0, 0.25 * s));   // front brake duct scoop
    // mirror stalks
    carbon.push(strut([0.78, 0.6, 0.4 * s], [0.84, 0.74, 0.55 * s], 0.01, 0.4), strut([0.68, 0.6, 0.42 * s], [0.8, 0.74, 0.55 * s], 0.008, 0.4));
    // rear wing endplates (simplified for 2026)
    (G2.rwEnd = G2.rwEnd || {})[s] = plate([[-1.98, 0.56], [-1.99, 0.98], [-2.03, 1.06], [-2.1, 1.1], [-2.46, 1.1], [-2.52, 1.06], [-2.55, 0.99], [-2.5, 0.68], [-2.42, 0.6], [-2.28, 0.55]], 0.016, 0.5 * s);
    // swan-neck pylons
    carbon.push(smoothPlate([[-2.16, 0.42], [-2.1, 0.86], [-2.24, 0.88], [-2.3, 0.44]], 0.012, 0.035 * s, 16));
  }
  // rear crash structure
  carbon.push(loft([[-2.2, 0, 0.07, 0.44, 0.26, 2.4, 2.4], [-2.4, 0, 0.055, 0.42, 0.3, 2.4, 2.4], [-2.52, 0, 0.04, 0.4, 0.32, 2.4, 2.4]], 6, 16));
  // halo with an aero fairing on the top hoop
  const halo = new THREE.CatmullRomCurve3([[-0.36, 0.72, 0.33], [-0.3, 0.93, 0.37], [0.12, 1.005, 0.33], [0.42, 1.0, 0.14], [0.48, 1.0, 0], [0.42, 1.0, -0.14], [0.12, 1.005, -0.33], [-0.3, 0.93, -0.37], [-0.36, 0.72, -0.33]].map((p) => new THREE.Vector3(...p)));
  carbon.push(sweep(halo, 72, 0.034, 0.022), sweep(new THREE.CatmullRomCurve3([[0.47, 1.0, 0], [0.62, 0.86, 0], [0.77, 0.7, 0]].map((p) => new THREE.Vector3(...p))), 20, 0.02, 0.04));
  // cockpit rim and headrest
  const rimC = new THREE.CatmullRomCurve3([...Array(24)].map((_, k) => { const a = (k / 24) * Math.PI * 2; return new THREE.Vector3(0.1 + Math.cos(a) * 0.42, 0.705, Math.sin(a) * 0.27); }), true);
  carbon.push(new THREE.TubeGeometry(rimC, 48, 0.03, 8, true));
  // nose pitot tube and antennae
  carbon.push(new THREE.CylinderGeometry(0.006, 0.006, 0.24, 8).rotateZ(Math.PI / 2).translate(2.8, 0.225, 0), new THREE.CylinderGeometry(0.004, 0.004, 0.12, 6).translate(1.4, 0.64, 0), new THREE.CylinderGeometry(0.004, 0.004, 0.1, 6).translate(-0.8, 0.98, 0.1));
  G2.carbon = mergeGeos(carbon);
  // dark details: cockpit opening, headrest, airbox and sidepod inlets, louvres, rear cooling outlet
  const dark = [];
  dark.push(new THREE.CircleGeometry(1, 32).scale(0.42, 0.27, 1).rotateX(-Math.PI / 2).translate(0.1, 0.708, 0));
  dark.push(new THREE.TorusGeometry(0.17, 0.05, 8, 20, Math.PI).rotateX(-Math.PI / 2).rotateY(Math.PI / 2).translate(-0.22, 0.72, 0));
  dark.push(new THREE.SphereGeometry(0.1, 16, 10).scale(0.3, 1, 1.2).translate(-0.36, 0.9, 0));
  for (const s of [1, -1]) {
    // sidepod inlet: a flat, rounded opening rather than a bulge
    dark.push(new THREE.CircleGeometry(1, 28).scale(0.15, 0.085, 1).rotateY(Math.PI / 2).translate(0.975, 0.5, 0.47 * s));
    for (let k = 0; k < 5; k++) { const x = -0.35 - k * 0.11, top = 0.47 - k * 0.022; dark.push(box(0.07, 0.006, 0.12, x, top + 0.005, 0.44 * s, 0.25 * s, 0, 0.12)); }
  }
  dark.push(new THREE.SphereGeometry(1, 12, 8).scale(0.02, 0.06, 0.07).translate(-2.06, 0.49, 0));
  G2.dark = mergeGeos(dark);
  // active aero: front flaps 1 and 2, rear flaps (both upper elements)
  G2.fwFlap1 = spanUV(wingElement(0.21, 0.09, 1.72, 0, 0, 16, { tipRise: 0.08, tipAoA: 8 }));
  G2.fwFlap2 = spanUV(wingElement(0.15, 0.09, 1.66, 0, 0, 28, { tipRise: 0.09, tipAoA: 10 }));
  G2.rwMain = spanUV(wingElement(0.3, 0.11, 0.98, -2.03, 0.87, 6));
  G2.rwFlap = spanUV(mergeGeos([wingElement(0.19, 0.1, 0.98, 0, 0, 0), wingElement(0.12, 0.1, 0.98, -0.16, 0.07, 14)]));
  // mirror housings (wing-shaped) and t-cam
  // rear-view mirrors: rounded aero housing with the glass on its rear face
  const mshape = new THREE.Shape(), mw = 0.085, mh = 0.032, mr = 0.018;
  mshape.moveTo(-mw + mr, -mh); mshape.lineTo(mw - mr, -mh); mshape.quadraticCurveTo(mw, -mh, mw, -mh + mr); mshape.lineTo(mw, mh - mr); mshape.quadraticCurveTo(mw, mh, mw - mr, mh);
  mshape.lineTo(-mw + mr, mh); mshape.quadraticCurveTo(-mw, mh, -mw, mh - mr); mshape.lineTo(-mw, -mh + mr); mshape.quadraticCurveTo(-mw, -mh, -mw + mr, -mh);
  G2.accent = mergeGeos([1, -1].map((s) => new THREE.ExtrudeGeometry(mshape, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.006, bevelSegments: 3, curveSegments: 8 }).rotateY(Math.PI / 2).translate(0.832, 0.765, 0.56 * s)));
  G2.mirrorGlass = new THREE.PlaneGeometry(0.152, 0.05).rotateY(-Math.PI / 2);
  G2.tcam = box(0.16, 0.05, 0.08, -0.36, 1.02, 0);
  G2.exhaust = new THREE.CylinderGeometry(0.042, 0.048, 0.3, 18, 1, true).rotateZ(Math.PI / 2 - 0.12).translate(-2.15, 0.53, 0);
  // driver: helmet shell (longer than wide), chin guard, visor, rear spoiler, HANS collar, shoulders
  G2.helmet = loft([
    [0.158, 0, 0.03, -0.01, -0.1, 2.2, 2.6], [0.142, 0, 0.088, 0.06, -0.118, 2.3, 2.6], [0.1, 0, 0.112, 0.118, -0.122, 2.2, 2.7], [0.04, 0, 0.12, 0.148, -0.118, 2.15, 2.8],
    [-0.03, 0, 0.12, 0.15, -0.108, 2.15, 2.8], [-0.09, 0, 0.112, 0.135, -0.09, 2.2, 2.6], [-0.135, 0, 0.088, 0.1, -0.06, 2.3, 2.4], [-0.162, 0, 0.035, 0.05, -0.02, 2.4, 2.4],
  ], 40, 40);
  { // spherical uvs (front of the helmet at u = 0.5, top at v = 1) so the helmet livery wraps like a real paint scheme
    const p = G2.helmet.attributes.position, uv = G2.helmet.attributes.uv;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i) - 0.01, z = p.getZ(i), r = Math.hypot(x, y, z) || 1, ph = Math.atan2(z, -x); uv.setXY(i, (ph < 0 ? ph + Math.PI * 2 : ph) / (Math.PI * 2), 1 - Math.acos(clamp(y / r, -1, 1)) / Math.PI); }
  }
  // visor: a curved band across the eye port, standing just proud of the shell
  G2.visor = new THREE.CylinderGeometry(0.123, 0.12, 0.058, 40, 1, true, Math.PI / 2 - 1.15, 2.3).scale(1.04, 1, 1).translate(0.018, 0.04, 0);
  G2.chin = new THREE.BufferGeometry();
  G2.spoiler = mergeGeos([box(0.06, 0.008, 0.11, -0.15, 0.07, 0, 0, 0, -0.3), box(0.04, 0.018, 0.006, -0.145, 0.062, 0.05), box(0.04, 0.018, 0.006, -0.145, 0.062, -0.05)]);
  G2.hans = mergeGeos([new THREE.TorusGeometry(0.12, 0.028, 8, 18, Math.PI * 1.15).rotateX(Math.PI / 2).rotateY(Math.PI * 0.42).translate(-0.02, -0.15, 0), box(0.18, 0.02, 0.24, -0.1, -0.16, 0)]);
  G2.shoulders = new THREE.CapsuleGeometry(0.07, 0.26, 8, 16).rotateX(Math.PI / 2).translate(-0.12, -0.26, 0); // kept below the cockpit rim
  // tyres (705 mm front / 710 mm rear on 18" rims); v maps outer wall 0..0.35, tread 0.36..0.64, inner wall 0.65..1
  const r0 = 0.229;
  const tyre = (R, w) => {
    const prof = [[r0, -w / 2 + 0.012], [r0 + 0.02, -w / 2], [R - 0.05, -w / 2 - 0.01], [R - 0.02, -w / 2 + 0.006], [R, -w / 2 + 0.03], [R, w / 2 - 0.03], [R - 0.02, w / 2 - 0.006], [R - 0.05, w / 2 + 0.01], [r0 + 0.02, w / 2], [r0, w / 2 - 0.012]];
    const g = new THREE.LatheGeometry(prof.map((p) => new THREE.Vector2(p[0], p[1])), 72); g.rotateX(Math.PI / 2);
    const uv = g.attributes.uv, p = g.attributes.position;
    for (let i = 0; i < uv.count; i++) {
      const r = Math.hypot(p.getX(i), p.getY(i)), z = p.getZ(i), onTread = r > R - 0.018;
      uv.setY(i, onTread ? 0.36 + ((z + w / 2) / w) * 0.28 : z > 0 ? 0.35 * (1 - (r - r0) / (R - r0)) : 0.65 + 0.35 * ((r - r0) / (R - r0)));
    }
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i)); // sidewall print reads correctly from outside
    return g;
  };
  G2.tyreF = tyre(0.3525, 0.28); G2.tyreR = tyre(0.355, 0.375);
  // exposed 2026 rims: barrel, lip, ten spokes, hub; centre-lock nut is separate (coloured)
  const rimG = (w) => {
    const zf = w / 2 - 0.045, parts = [new THREE.CylinderGeometry(r0, r0, w - 0.03, 40, 1, true).rotateX(Math.PI / 2)];
    for (let k = 0; k < 10; k++) {
      // flat, tapered spokes dished slightly inward toward the hub
      const sh = new THREE.Shape(); sh.moveTo(0.06, -0.013); sh.lineTo(r0 - 0.012, -0.021); sh.lineTo(r0 - 0.012, 0.021); sh.lineTo(0.06, 0.013); sh.closePath();
      const sp = new THREE.ExtrudeGeometry(sh, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 1 });
      sp.rotateY(-0.12).translate(0, 0, zf - 0.012).rotateZ((k / 10) * Math.PI * 2 + 0.08); parts.push(sp);
    }
    parts.push(new THREE.CylinderGeometry(0.06, 0.068, 0.07, 24).rotateX(Math.PI / 2).translate(0, 0, zf - 0.01));
    parts.push(new THREE.RingGeometry(0.06, r0, 40).translate(0, 0, zf - 0.06));
    return mergeGeos(parts);
  };
  G2.rimLip = new THREE.TorusGeometry(r0 - 0.003, 0.009, 8, 48);
  G2.rimF = rimG(0.28); G2.rimR = rimG(0.375);
  G2.nut = new THREE.CylinderGeometry(0.034, 0.034, 0.03, 6).rotateX(Math.PI / 2);
  G2.blurDisc = new THREE.CircleGeometry(r0 - 0.006, 40);
  G2.swSimple = mergeGeos([box(0.035, 0.13, 0.27, 0.01, 0, 0), new THREE.CapsuleGeometry(0.022, 0.1, 4, 8).rotateX(0.22).translate(0.005, -0.005, 0.15), new THREE.CapsuleGeometry(0.022, 0.1, 4, 8).rotateX(-0.22).translate(0.005, -0.005, -0.15)]);
  G2.glove = new THREE.CapsuleGeometry(0.03, 0.05, 4, 10);
  // gloved fist closed around a wheel grip (grip runs along y): back of hand, wrapped fingers, thumb over the top; cuff separate
  G2.fist = {}; G2.cuff = {};
  for (const sd of [1, -1]) {
    G2.fist[sd] = mergeGeos([
      new THREE.SphereGeometry(1, 16, 12).scale(0.026, 0.045, 0.03).translate(-0.022, 0, 0.012 * sd),
      new THREE.TorusGeometry(0.026, 0.0125, 8, 18, Math.PI * 1.45).rotateX(Math.PI / 2).rotateY(sd > 0 ? 0.35 : Math.PI - 0.35 + Math.PI * 0.55).translate(0, 0.012, 0),
      new THREE.TorusGeometry(0.026, 0.012, 8, 18, Math.PI * 1.45).rotateX(Math.PI / 2).rotateY(sd > 0 ? 0.35 : Math.PI - 0.35 + Math.PI * 0.55).translate(0, -0.014, 0),
      new THREE.CapsuleGeometry(0.011, 0.032, 4, 10).rotateZ(Math.PI / 2).translate(0.012, 0.04, 0.004 * sd),
    ]);
    G2.cuff[sd] = new THREE.CylinderGeometry(0.034, 0.037, 0.05, 16).rotateZ(Math.PI / 2 - 0.5).translate(-0.05, -0.03, 0.02 * sd);
  }
  G2.limb = new THREE.LatheGeometry([[0.001, 0], [0.034, 0.025], [0.043, 0.22], [0.04, 0.55], [0.032, 0.9], [0.028, 0.975], [0.001, 1]].map(([r, y]) => new THREE.Vector2(r, y)), 20); // forearm: muscle near the elbow, narrow wrist
  G2.upperArm = new THREE.LatheGeometry([[0.001, 0], [0.046, 0.04], [0.053, 0.2], [0.05, 0.5], [0.043, 0.85], [0.038, 0.96], [0.001, 1]].map(([r, y]) => new THREE.Vector2(r, y)), 20);
  G2.elbow = new THREE.SphereGeometry(0.04, 16, 12);
  G2.disc = new THREE.CylinderGeometry(0.15, 0.15, 0.032, 28).rotateX(Math.PI / 2);
  G2.blob = new THREE.PlaneGeometry(6.4, 2.8).rotateX(-Math.PI / 2);
  return G2;
}

// relative luminance (0..1) of a #rrggbb colour
const lum = (c) => { const n = parseInt(c.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
// ---- imported driver and helmet (Sketchfab, CC BY 4.0) --------------------------------
function loadModels() {
  if (typeof MODEL_DATA === 'undefined') return Promise.resolve();
  const L = new GLTFLoader(); L.setMeshoptDecoder(MeshoptDecoder);
  // packed models arrive with interleaved vertex data; the merging below wants plain attributes
  const plain = (g) => { g.scene.traverse((o) => { if (!o.geometry) return; for (const [k, a] of Object.entries(o.geometry.attributes)) if (a.isInterleavedBufferAttribute) o.geometry.setAttribute(k, a.clone()); }); return g; };
  const get = (k) => fetch(MODEL_DATA[k]).then((r) => r.arrayBuffer()).then((b) => new Promise((ok, no) => L.parse(b, '', ok, no))).then(plain);
  return Promise.all([get('helmet'), get('driver'), MODEL_DATA.crew ? get('crew') : null]).then(([h, d, cr]) => { GFX.models = { helmet: prepHelmet(h.scene), driver: prepDriver(d.scene), crew: cr ? prepDriver(cr.scene) : null }; })
    .then(() => (typeof CAR27_DATA === 'undefined' || !GFX.models ? null : Promise.all(['hq', 'game', 'far'].map((k) => fetch(CAR27_DATA[k]).then((r) => r.arrayBuffer()).then((b) => new Promise((ok, no) => L.parse(b, '', ok, no))).then(plain))).then(([hq, gm, fr]) => { GFX.models.car27 = { hq: prepCar27(hq.scene), game: prepCar27(gm.scene), far: prepCar27(fr.scene) }; })))
    .catch((e) => console.warn('driver models unavailable', e));
}
// the 2027 car: one geometry per finish (paint, carbon, metal, glass, light), dequantized and baked into the car frame
function prepCar27(root) {
  root.updateMatrixWorld(true); const out = {};
  root.traverse((o) => {
    if (!o.isMesh) return; const g = new THREE.BufferGeometry(), a = o.geometry.attributes.position, f = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { f[i * 3] = a.getX(i); f[i * 3 + 1] = a.getY(i); f[i * 3 + 2] = a.getZ(i); }
    g.setAttribute('position', new THREE.BufferAttribute(f, 3)); g.setIndex(o.geometry.index.clone()); g.applyMatrix4(o.matrixWorld);
    g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere();
    out[o.material.name] = g;
  });
  return out;
}
// the 2027 car's paint: the team's colour and design (liveryDesign), the race number on the nose and a sponsor on each
// sidepod, worked out from the position on the body (the model has no usable texture layout)
function car27Decals(team, num) {
  const mk = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.userData.keep = true; return t; };
  const ink = lum(team.c1) > 0.5 ? '#111317' : '#ffffff', sp = GFX.tex.sponsors[hashStr(team.id) % GFX.tex.sponsors.length];
  const numT = mk(256, 128, (g, w, h) => { g.font = '900 104px "Saira Condensed", Arial Black, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = team.numStyle === 'gold' ? '#ffcf3a' : ink; g.fillText(String(num), w / 2, h / 2 + 6); });
  const spT = mk(512, 128, (g, w, h) => { g.font = '800 74px "Saira Condensed", Arial Black, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = ink; g.fillText(sp[0], w / 2, h / 2 + 4); });
  return { numT, spT };
}
function car27Paint(team, num, baseId, geo, FIN) {
  const mat = new THREE.MeshPhysicalMaterial(Object.assign({ color: team.c1, roughness: team.matte ? 0.5 : 0.3, metalness: 0.05, clearcoat: team.matte ? 0.1 : 0.9, clearcoatRoughness: 0.06 }, FIN || {}));
  liveryDesign(mat, team, baseId, geo);
  const D = car27Decals(team, num), prev = mat.onBeforeCompile, k0 = mat.customProgramCacheKey();
  mat.userData.ownTex = [D.numT, D.spT]; // this car's own decal pictures (the shader uses them, not .map): freed with the car
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(mat, sh, r);
    sh.uniforms.uNumT = { value: D.numT }; sh.uniforms.uSpT = { value: D.spT };
    if (!/varying vec3 vLp;/.test(sh.vertexShader)) sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLp = position;');
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLn;').replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvLn = objectNormal;');
    if (!/varying vec3 vLp;/.test(sh.fragmentShader)) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vLn; uniform sampler2D uNumT, uSpT;')
      .replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 n = normalize(vLn); vec2 uv = vec2(-1.0); float which = 0.0;
        if (n.y > 0.55 && vLp.x > 1.72 && vLp.x < 2.32 && abs(vLp.z) < 0.15) { uv = vec2((0.15 - vLp.z) / 0.3, (2.32 - vLp.x) / 0.6); which = 1.0; } // read from in front of the car
        else if (abs(n.z) > 0.55 && vLp.x > -0.95 && vLp.x < 0.25 && vLp.y > 0.26 && vLp.y < 0.56) { uv = vec2(n.z > 0.0 ? (vLp.x + 0.95) / 1.2 : (0.25 - vLp.x) / 1.2, (vLp.y - 0.26) / 0.3); which = 2.0; }
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) { vec4 t = which > 1.5 ? texture2D(uSpT, uv) : texture2D(uNumT, uv); diffuseColor.rgb = mix(diffuseColor.rgb, t.rgb, t.a); } }`);
  };
  mat.customProgramCacheKey = () => k0 + '-car27';
  return mat;
}
// helmet parts baked into car space: front faces +x, about 0.31 m long, centred on the head pivot
function prepHelmet(root) {
  root.updateMatrixWorld(true);
  const parts = { shell: [], visor: [], metal: [], dark: [], inner: [] };
  const kind = { Material: 'shell', 'Material.003': 'visor', metalser: 'metal', dershat: 'dark', 'Material.004': 'inner' };
  // the packed helmet stores its normals as 8-bit integers, which merging turns into zeros (a flat, unlit helmet):
  // they're dropped here and worked out again in full precision below
  root.traverse((o) => { if (o.isMesh) { const g = o.geometry.clone().applyMatrix4(o.matrixWorld); for (const k of Object.keys(g.attributes)) if (!['position', 'uv'].includes(k)) g.deleteAttribute(k);
    for (const k of ['position', 'uv']) { const at = g.attributes[k]; if (at && !(at.array instanceof Float32Array)) { const f = new Float32Array(at.count * at.itemSize); for (let i = 0; i < at.count; i++) for (let c = 0; c < at.itemSize; c++) f[i * at.itemSize + c] = at.getComponent(i, c); g.setAttribute(k, new THREE.BufferAttribute(f, at.itemSize)); } }
    (parts[kind[o.material.name]] || parts.dark).push(g); } });
  const out = {};
  for (const [k, list] of Object.entries(parts)) if (list.length) out[k] = mergeGeometries(list.map((g) => (g.index ? g : g)), false);
  const box = new THREE.Box3(); out.shell.computeBoundingBox(); box.copy(out.shell.boundingBox);
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3()), k = 0.31 / Math.max(size.x, size.z);
  const front = size.x >= size.z ? 'x' : 'z';
  for (const g of Object.values(out)) {
    g.translate(-c.x, -c.y, -c.z).scale(k, k, k);
    if (front === 'z') g.rotateY(-Math.PI / 2);
    g.rotateY(Math.PI); // the visor faces -x in the source
    g.computeVertexNormals(); g.computeBoundingSphere();
  }
  { // wrap-around uvs for the paint scheme: front at u = 0.5, crown at the top of the texture
    const p = out.shell.attributes.position, uv = new Float32Array(p.count * 2);
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), r = Math.hypot(x, y, z) || 1, ph = Math.atan2(z, -x); uv[i * 2] = (ph < 0 ? ph + Math.PI * 2 : ph) / (Math.PI * 2); uv[i * 2 + 1] = 1 - Math.acos(clamp(y / r, -1, 1)) / Math.PI; }
    out.shell.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  }
  return out;
}
// each driver's own helmet design: team colours plus a personal colour and one of several classic patterns
// painted images are shared: the same image for every car of a team (or every car) is built once.
// iPhones cap the total size of painted images a page may hold; one copy per car went over it in a full race.
const TEXMEMO = {};
function memoTex(key, make) { return TEXMEMO[key] || (TEXMEMO[key] = make()); }
// paint with the drawing code written for W x H into a canvas `k` times smaller (same picture, a quarter of the memory at k=2)
function scaledTex(W, H, k, draw) { return canvasTex(W / k, H / k, (g) => { g.scale(1 / k, 1 / k); draw(g, W, H); }); }
const PHONE_GFX = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

function driverHelmetTexture(team, dr) { return memoTex('dh' + team.id + dr.code, () => driverHelmetTexture0(team, dr)); }
function driverHelmetTexture0(team, dr) {
  const hsh = hashStr(dr.code), pat = hsh % 5, hue = (hsh >> 3) % 360;
  const personal = `hsl(${hue}, 85%, ${45 + ((hsh >> 9) % 15)}%)`, base = lum(team.c2) > 0.18 && lum(team.c2) < 0.92 ? team.c2 : team.c1, alt = base === team.c1 ? team.c2 : team.c1;
  return scaledTex(1024, 512, 2, (g, w, h) => {
    // u: 0..1 around the head (front/visor at 0.5), v: crown at the top
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    g.fillStyle = alt;
    if (pat === 0) { for (const dx of [-0.07, 0, 0.07]) g.fillRect(w * (0.5 + dx) - w * 0.02, 0, w * 0.04, h * 0.5); g.fillRect(0, 0, w * 0.03, h * 0.5); } // racing stripes over the crown
    if (pat === 1) { g.beginPath(); g.moveTo(0, h * 0.55); for (let k = 0; k <= 8; k++) g.lineTo(w * k / 8, h * (k % 2 ? 0.3 : 0.5)); g.lineTo(w, h); g.lineTo(0, h); g.fill(); } // zig-zag lower half
    if (pat === 2) { g.fillRect(0, h * 0.33, w, h * 0.12); g.fillStyle = personal; g.fillRect(0, h * 0.45, w, h * 0.05); } // band round the head
    if (pat === 3) { g.beginPath(); g.moveTo(w * 0.5, h * 0.05); g.lineTo(w * 0.15, h * 0.62); g.lineTo(w * 0.3, h * 0.62); g.lineTo(w * 0.5, h * 0.25); g.lineTo(w * 0.7, h * 0.62); g.lineTo(w * 0.85, h * 0.62); g.closePath(); g.fill(); } // chevron from the brow
    if (pat === 4) { g.fillRect(0, 0, w * 0.5, h); } // split left/right
    // personal colour accents: stars on the crown
    g.fillStyle = personal;
    const star = (cx, cy, r) => { g.beginPath(); for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? r * 0.45 : r; g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); } g.closePath(); g.fill(); };
    if (pat !== 2) for (let k = 0; k < 4; k++) star(w * (0.1 + k * 0.27), h * 0.12, h * 0.05);
    // brow strip above the visor carries the team name, numbers on both sides, dark chin
    g.fillStyle = '#121417'; g.fillRect(w * 0.38, h * 0.36, w * 0.24, h * 0.06);
    g.fillStyle = '#fff'; g.font = `700 ${h * 0.045}px "Saira Condensed", Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(team.name.toUpperCase().slice(0, 18), w * 0.5, h * 0.39);
    g.font = `800 ${h * 0.12}px "Saira Condensed", Arial`; g.lineWidth = h * 0.012; g.strokeStyle = '#121417';
    for (const u of [0.25, 0.75]) { g.strokeText(String(dr.num), w * u, h * 0.5); g.fillText(String(dr.num), w * u, h * 0.5); }
    g.fillStyle = '#16181b'; g.fillRect(0, h * 0.8, w, h * 0.2);
  });
}
// 2026-regulations car body (wheels removed in tools/prep_car.mjs): baked into car space, scaled so its axles
// sit on the game's wheel centres (wheelbase 3.4 m), split into livery and rear-light parts
function prepDriver(root) {
  root.traverse((o) => { if (o.isSkinnedMesh) { o.frustumCulled = false; o.castShadow = true; } });
  return root;
}
// team race suit: the source suit's shading and seams, recoloured to the team (cached per team)
function suitFromModel(img, team, part = '') {
  GFX.suitCache = GFX.suitCache || {};
  if (GFX.suitCache[team.id + part]) return GFX.suitCache[team.id + part];
  const w = img.width, h = img.height, c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, w, h), p = d.data;
  const rgb = (hx) => [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16));
  const A = rgb(team.c1), B = rgb(lum(team.c2) > 0.18 ? team.c2 : team.c3);
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i], gg = p[i + 1], b = p[i + 2], L = (0.3 * r + 0.59 * gg + 0.11 * b) / 255, sat = (Math.max(r, gg, b) - Math.min(r, gg, b)) / 255;
    const t = sat < 0.12 && L > 0.86 ? 1 : 0, shade = 0.84 + 0.2 * Math.min(1, L * 1.2);   // only the brightest trim takes the second colour; the rest is the team colour with soft shading
    for (let k = 0; k < 3; k++) p[i + k] = Math.min(255, (t ? B[k] : A[k]) * shade);
  }
  g.putImageData(d, 0, 0);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false; tex.userData.keep = true;
  return (GFX.suitCache[team.id + part] = tex);
}
// seated driver from the rigged model: reclined in the tub, hands reaching for the wheel (see updateArms)
function makeAvatar(team, body) {
  const av = SkeletonUtils.clone(GFX.models.driver), pivot = new THREE.Group(), seat = new THREE.Group();
  seat.add(av); pivot.add(seat); body.add(pivot);
  av.rotation.y = Math.PI / 2;            // the model faces +z; the car faces +x
  seat.rotation.z = 0.95;                 // reclined F1 seating position (lying well back, shoulders below the rim)
  const bones = {}; av.traverse((o) => { if (o.isBone) bones[o.name.replace(/_\d+$/, '')] = o; });
  let hands = null;
  av.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    if (o.material.name === 'Wolf3D_Outfit_Top') o.material = new THREE.MeshStandardMaterial({ map: suitFromModel(o.material.map.image, team), roughness: 0.85 });
    else { o.material = new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.75 }); hands = o; } // bare hands become race gloves
  });
  // put the neck just under the helmet pivot
  pivot.updateMatrixWorld(true);
  const neck = (bones.Neck || bones.Head).getWorldPosition(new THREE.Vector3()); body.worldToLocal(neck);
  pivot.position.set(-0.13 - neck.x, 0.7 - neck.y, -neck.z);
  // fingers closed around the grips
  for (const sd of ['Left', 'Right']) for (const f of ['Index', 'Middle', 'Ring', 'Pinky']) for (const j of [1, 2, 3]) {
    const b = bones[sd + 'Hand' + f + j]; if (b) b.rotateZ((sd === 'Left' ? 1 : -1) * (j === 1 ? 0.9 : 1.1));
  }
  const ik = ['Left', 'Right'].map((sd) => ({ up: bones[sd + 'Arm'], fore: bones[sd + 'ForeArm'], hand: bones[sd + 'Hand'] }));
  ik.forEach((a) => { a.rest = [a.up.quaternion.clone(), a.fore.quaternion.clone()]; });
  return { root: pivot, ik, hands, bones };
}
function liveryTexture(team, num, hi) {
  if (GFX.models && GFX.models.car27) return memoTex('blank', () => canvasTex(4, 4, (g) => { g.fillStyle = '#888'; g.fillRect(0, 0, 4, 4); })); // hidden body: no livery needed
  return memoTex('lv' + team.id + num + (hi ? 'h' : ''), () => liveryTexture0(team, num, hi));
}
function liveryTexture0(team, num, hi) {
  return canvasTex(hi ? 2048 : 1024, hi ? 1024 : 512, (g, w, h) => {
    if (hi) g.scale(2, 2), (w /= 2), (h /= 2);
    // u: nose (0) -> tail (1); v around the section, 0.25 = top centre, 0.75 = underside
    g.fillStyle = team.c1; g.fillRect(0, 0, w, h);
    if (team.split) { g.fillStyle = team.c2; g.fillRect(0, h * 0.25, w, h * 0.27); }
    const grad = g.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,0.16)'); g.fillStyle = grad; g.fillRect(0, 0, w, h);
    // exposed carbon on the lower bodywork (a 2026 weight-saving look)
    const cy0 = h * 0.6, cy1 = h * 0.9;
    g.fillStyle = '#17191c'; g.fillRect(0, cy0, w, cy1 - cy0);
    for (let y = cy0; y < cy1; y += 4) for (let x = 0; x < w; x += 4) { g.fillStyle = ((x + y) / 4) % 2 ? '#202327' : '#141619'; g.fillRect(x, y, 4, 4); }
    g.fillStyle = team.c2; g.fillRect(0, cy0 - 3, w, 3); g.fillRect(0, cy1, w, 3);
    if (team.tip) { g.fillStyle = team.tip; g.fillRect(0, 0, w * 0.045, h); }
    // every team shares the SF-25 layout: shaded base, a c2 swoosh over the engine cover and sidepod tops, partner logos
    {
      const sh = g.createLinearGradient(0, 0, 0, h * 0.53); sh.addColorStop(0, 'rgba(0,0,0,0.14)'); sh.addColorStop(0.47, 'rgba(255,255,255,0.08)'); sh.addColorStop(1, 'rgba(0,0,0,0.14)'); g.fillStyle = sh; g.fillRect(0, 0, w, h * 0.53);
      // a near-black second colour would just read as bare carbon from above, so those teams get an outline only
      const swCol = team.split ? team.c3 : team.c2, solid = lum(swCol) > 0.18, pin = solid ? (lum(swCol) > 0.6 ? team.c3 : '#ffffff') : team.c3;
      for (const s of [1, -1]) {
        const v = (k) => h * (0.25 - s * k);
        g.beginPath(); g.moveTo(w * 0.36, v(0.0)); g.bezierCurveTo(w * 0.46, v(0.03), w * 0.52, v(0.18), w * 0.64, v(0.2));
        g.lineTo(w * 0.8, v(0.17)); g.bezierCurveTo(w * 0.88, v(0.15), w * 0.9, v(0.04), w * 0.94, v(0.03)); g.lineTo(w * 0.94, v(0.0));
        if (solid) { g.closePath(); g.fillStyle = swCol; g.fill(); }
        g.strokeStyle = pin; g.lineWidth = solid ? 1.5 : 3; g.stroke();
      }
      g.fillStyle = team.split ? team.c2 : team.c1; g.fillRect(w * 0.42, h * 0.215, w * 0.58, h * 0.07); // team-colour spine so the car reads from the chase camera
      // fuel-partner roundels and partner logos in white on red / red on white
      for (const [u, vv, flip] of [[0.5, 0.11, false], [0.5, 0.39, true]]) {
        g.save(); g.translate(w * u, h * vv); if (flip) g.scale(-1, -1);
        g.fillStyle = '#ffd200'; g.beginPath(); g.arc(0, 0, 13, Math.PI, 0); g.lineTo(9, 12); g.lineTo(-9, 12); g.closePath(); g.fill();
        g.fillStyle = '#e10600'; g.fillRect(-9, 4, 18, 3);
        g.restore();
      }
      const small = [[0.08, 0.17, 'UNICAP'], [0.08, 0.33, 'UNICAP'], [0.27, 0.13, 'VELO'], [0.27, 0.37, 'VELO'], [0.38, 0.16, 'IBEX'], [0.38, 0.34, 'IBEX'], [0.74, 0.2, 'ARCLINE'], [0.74, 0.3, 'ARCLINE']];
      g.font = '700 15px "Saira Condensed", Arial Narrow, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const [u, vv, t] of small) { g.save(); g.translate(w * u, h * vv); if (vv > 0.25) g.scale(-1, -1); g.fillStyle = u > 0.6 ? (lum(team.c2) > 0.6 ? team.c1 : '#ffffff') : (lum(team.c1) > 0.6 ? '#16181b' : '#ffffff'); g.fillText(t, 0, 0); g.restore(); }
    }
    // accent sweeps from the nose along the flanks
    for (const [yA, yB, sgn] of []) {
      g.beginPath(); g.moveTo(w * 0.02, h * 0.25); g.bezierCurveTo(w * 0.25, h * (yA + 0.02 * sgn), w * 0.5, h * yA, w, h * yA - 4 * sgn);
      g.lineTo(w, h * yB); g.bezierCurveTo(w * 0.55, h * yB, w * 0.3, h * (0.25 + (yB - 0.25) * 0.4), w * 0.05, h * 0.25); g.fillStyle = team.split ? team.c3 : team.c2; g.fill();
    }
    // sponsor panels: title sponsor on the engine cover/sidepods, small logos on the nose
    const sp = GFX.tex.sponsors, pick = hashStr(team.id);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const [y0, flip] of [[0.115, false], [0.385, true]]) {
      g.save(); g.translate(w * 0.62, h * y0); if (flip) g.scale(-1, -1);
      g.fillStyle = team.c3; g.font = '800 36px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(sp[pick % sp.length][0], 0, 0);
      g.restore();
    }
    g.save(); g.translate(w * 0.3, h * 0.25); g.rotate(Math.PI / 2); g.fillStyle = team.c3; g.font = '700 18px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(sp[(pick + 5) % sp.length][0], 0, 0); g.restore();
    // race numbers: nose top, engine cover sides
    g.fillStyle = '#ffffff'; g.strokeStyle = 'rgba(0,0,0,0.65)'; g.lineWidth = 5; g.font = '800 70px "Saira Condensed", Arial Narrow, sans-serif';
    g.save(); g.translate(w * 0.16, h * 0.25); g.rotate(Math.PI / 2); g.strokeText(String(num), 0, 0); g.fillText(String(num), 0, 0); g.restore();
    g.font = '800 56px "Saira Condensed", Arial Narrow, sans-serif';
    g.save(); g.translate(w * 0.84, h * 0.17); g.strokeText(String(num), 0, 0); g.fillText(String(num), 0, 0); g.restore();
    g.save(); g.translate(w * 0.84, h * 0.33); g.scale(-1, -1); g.strokeText(String(num), 0, 0); g.fillText(String(num), 0, 0); g.restore();
  });
}
function panelNormalMap() {
  if (GFX.panelN) return GFX.panelN;
  const w = 1024, h = 512, c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#3c3c3c'; g.lineWidth = 2.5; g.fillStyle = '#4a4a4a';
  const seam = (pts) => { g.beginPath(); pts.forEach(([u, v], i) => (i ? g.lineTo(u * w, v * h) : g.moveTo(u * w, v * h))); g.stroke(); };
  for (const u of [0.15, 0.36, 0.633, 0.843]) seam([[u, 0.02], [u + 0.01, 0.25], [u, 0.48]]);
  seam([[0.15, 0.08], [0.85, 0.07]]); seam([[0.15, 0.42], [0.85, 0.43]]); seam([[0.36, 0.17], [0.63, 0.17]]); seam([[0.36, 0.33], [0.63, 0.33]]);
  for (let u = 0.17; u < 0.84; u += 0.035) for (const v of [0.085, 0.415]) { g.beginPath(); g.arc(u * w, v * h, 2.2, 0, 7); g.fill(); }
  const src = g.getImageData(0, 0, w, h).data, out = g.createImageData(w, h), d = out.data, H = (x, y) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = (H(x - 1, y) - H(x + 1, y)) * 3, ny = (H(x, y + 1) - H(x, y - 1)) * 3, l = Math.hypot(nx, ny, 1), i = (y * w + x) * 4;
    d[i] = (nx / l * 0.5 + 0.5) * 255; d[i + 1] = (ny / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  g.putImageData(out, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.flipY = false; t.anisotropy = GFX.maxAniso;
  return (GFX.panelN = t);
}
// painted wing elements with sponsor print: the rear flap carries the title sponsor across the span,
// front elements carry it once per side
function wingMaterial(team, kind) {
  const sp = GFX.tex.sponsors, pick = hashStr(team.id);
  const tex = TEXMEMO['wg' + team.id + kind] || (TEXMEMO['wg' + team.id + kind] = canvasTex(1024, 128, (g, w, h) => {
    g.fillStyle = team.c1; g.fillRect(0, 0, w, h);
    g.fillStyle = lum(team.c2) > 0.18 ? team.c2 : team.c3; g.fillRect(0, h * 0.86, w, h * 0.14);   // trailing-edge stripe
    if (kind === 'plain') return;
    g.fillStyle = lum(team.c1) > 0.55 ? '#121417' : '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const name = sp[(pick + (kind === 'rear' ? 2 : 3)) % sp.length][0];
    if (kind === 'rear') { g.font = '800 92px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(name, w / 2, h * 0.45); }
    else { g.translate(w, h); g.rotate(Math.PI); g.font = '800 70px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(name, w * 0.24, h * 0.45); g.fillText(name, w * 0.76, h * 0.45); }
  }));
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return new THREE.MeshPhysicalMaterial({ map: tex, roughness: team.matte ? 0.5 : 0.32, metalness: 0.05, clearcoat: team.matte ? 0.1 : 0.8, side: THREE.DoubleSide });
}
// sponsor-branded wing endplate; uv comes from the plate's shape coordinates
function endplateMaterial(team, x0, x1, y0, y1, mirror, big) {
  const sp = GFX.tex.sponsors, pick = hashStr(team.id), ek = 'ep' + team.id + [x0, x1, y0, y1, mirror, big].join();
  const tex = TEXMEMO[ek] || (TEXMEMO[ek] = canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = team.c1; g.fillRect(0, 0, w, h);
    const top = big ? (lum(team.split ? team.c3 : team.c2) > 0.18 ? (team.split ? team.c3 : team.c2) : team.c1) : team.c1;
    if (big) { g.fillStyle = top; g.fillRect(0, 0, w, h * 0.55); g.fillStyle = team.c1; g.fillRect(0, h * 0.55, w, h * 0.04); }
    g.fillStyle = team.c2; g.fillRect(0, h * 0.78, w, h * 0.1);
    g.fillStyle = '#16181b'; g.fillRect(0, h * 0.9, w, h * 0.1);
    const ink = (bg) => (lum(bg) > 0.55 ? '#121417' : '#ffffff');
    g.fillStyle = ink(top); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `800 ${big ? 64 : 60}px "Saira Condensed", Arial Narrow, sans-serif`; g.fillText(sp[(pick + 1) % sp.length][0], w / 2, h * 0.42);
    g.fillStyle = ink(team.c1); g.font = '700 24px "Saira Condensed", Arial Narrow, sans-serif'; g.fillText(team.name.toUpperCase(), w / 2, h * 0.68);
  }));
  const sx = 1 / (x1 - x0), sy = 1 / (y1 - y0);
  if (mirror) { tex.repeat.set(-sx, sy); tex.offset.set(1 + x0 * sx, -y0 * sy); } else { tex.repeat.set(sx, sy); tex.offset.set(-x0 * sx, -y0 * sy); }
  return new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.4, metalness: 0.05, clearcoat: 0.6 });
}
// helmet livery: u wraps around (front at 0.5), v runs top to bottom
function helmetTexture(team, num = '') { return memoTex('hm' + team.id + num, () => helmetTexture0(team, num)); }
function helmetTexture0(team, num = '') {
  return canvasTex(512, 256, (g, w, h) => {
    g.fillStyle = team.c2; g.fillRect(0, 0, w, h);
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(255,255,255,0.18)'); gr.addColorStop(1, 'rgba(0,0,0,0.2)'); g.fillStyle = gr; g.fillRect(0, 0, w, h);
    // swooping side band and crown stripe
    g.fillStyle = team.c1;
    g.beginPath(); g.moveTo(0, h * 0.42); g.bezierCurveTo(w * 0.25, h * 0.3, w * 0.4, h * 0.55, w * 0.5, h * 0.5); g.bezierCurveTo(w * 0.6, h * 0.55, w * 0.75, h * 0.3, w, h * 0.42); g.lineTo(w, h * 0.7); g.lineTo(0, h * 0.7); g.fill();
    g.fillStyle = team.c3; g.fillRect(0, h * 0.7, w, h * 0.03); g.fillRect(w * 0.47, 0, w * 0.06, h * 0.4);
    // unlocked career helmet designs
    if (team.helmet === 'gold') { const gg = g.createLinearGradient(0, 0, w, h); gg.addColorStop(0, '#f6d77a'); gg.addColorStop(0.5, '#c79a2b'); gg.addColorStop(1, '#f1cf6b'); g.fillStyle = gg; g.fillRect(0, 0, w, h * 0.42); }
    if (team.helmet === 'chequer') { const q = h * 0.07; for (let y = 0; y < h * 0.4; y += q) for (let x = 0; x < w; x += q) { g.fillStyle = ((x + y) / q) % 2 < 1 ? '#111' : '#f4f4f4'; g.fillRect(x, y, q, q); } }
    if (team.helmet === 'stars') { g.fillStyle = team.c3; for (let k = 0; k < 14; k++) { const x = ((k * 97) % 512) / 512 * w, y = (((k * 53) % 90) / 256) * h + 8, r = 7 + (k % 3) * 3; g.beginPath(); for (let j = 0; j < 10; j++) { const a = (j / 10) * Math.PI * 2 - Math.PI / 2, rr = j % 2 ? r * 0.45 : r; g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } g.fill(); } }
    g.fillStyle = team.numStyle === 'gold' ? '#ffcf3a' : '#ffffff'; g.font = '800 40px "Saira Condensed", Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(num), w * 0.25, h * 0.56); g.fillText(String(num), w * 0.75, h * 0.56);
    g.fillStyle = '#16181b'; g.fillRect(0, h * 0.82, w, h * 0.18);
  });
}
function suitTexture(team) { return memoTex('st' + team.id, () => suitTexture0(team)); }
function suitTexture0(team) {
  return canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = team.c1; g.fillRect(0, 0, w, h);
    g.fillStyle = team.c2; g.fillRect(0, h * 0.42, w, h * 0.12);
    for (let i = 0; i < 1800; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    g.fillStyle = '#fff'; g.font = '700 16px "Saira Condensed", Arial'; g.fillText(team.name.toUpperCase(), 10, h * 0.3);
  });
}

const CAR_SCALE = 1.08;
// a team's paint design (DESIGNS in data.js) laid over the car's base colour in the shader, by position on the car, so
// fades and splits run cleanly across every panel whatever the texture layout. Only the base colour is repainted:
// sponsor panels, numbers and accent parts keep theirs.
function liveryDesign(mat, team, baseId, geo) {
  const D = DESIGNS[baseId]; if (!D || !geo) return;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox, col = (k) => new THREE.Color(team[k] || k), U = {
    uBase: { value: new THREE.Color(team.c1) }, uMin: { value: bb.min.clone() }, uSize: { value: bb.max.clone().sub(bb.min) },
    uFade: { value: D.fade ? col(D.fade[0]) : new THREE.Color() }, uFadeR: { value: new THREE.Vector2(...(D.fade ? D.fade.slice(1) : [0, 0])) }, uHas: { value: new THREE.Vector4(D.fade ? 1 : 0, D.lower ? 1 : 0, D.belt ? 1 : 0, D.nose ? 1 : 0) },
    uLow: { value: D.lower ? col(D.lower[0]) : new THREE.Color() }, uLowH: { value: D.lower ? D.lower[1] : -1 },
    uBelt: { value: D.belt ? col(D.belt[0]) : new THREE.Color() }, uBeltH: { value: new THREE.Vector2(...(D.belt ? D.belt.slice(1) : [-1, 0])) },
    uNose: { value: D.nose ? col(D.nose[0]) : new THREE.Color() }, uNoseF: { value: D.nose ? D.nose[1] : 2 },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvLp = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vLp; uniform vec3 uBase, uMin, uSize, uFade, uLow, uBelt, uNose; uniform vec2 uFadeR, uBeltH; uniform float uLowH, uNoseF; uniform vec4 uHas;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 q = (vLp - uMin) / max(uSize, vec3(1e-3));       // x: rear 0 -> nose 1, y: floor 0 -> top 1
        float isBase = 1.0 - smoothstep(0.05, 0.13, distance(diffuseColor.rgb, uBase));
        vec3 c = uBase;
        if (uHas.x > 0.5) c = mix(c, uFade, 1.0 - smoothstep(uFadeR.y, uFadeR.x, q.x));            // fade: full at the rear end
        if (uHas.y > 0.5) c = mix(c, uLow, 1.0 - smoothstep(uLowH - 0.015, uLowH + 0.015, q.y));   // two-tone: the lower body
        if (uHas.z > 0.5) c = mix(c, uBelt, 1.0 - smoothstep(uBeltH.y * 0.5, uBeltH.y * 0.5 + 0.008, abs(q.y - uBeltH.x)));  // side stripe
        if (uHas.w > 0.5) c = mix(c, uNose, smoothstep(uNoseF, uNoseF + 0.02, q.x));              // the nose
        float lr = clamp(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(dot(uBase, vec3(0.2126, 0.7152, 0.0722)), 0.02), 0.7, 1.3);
        diffuseColor.rgb = mix(diffuseColor.rgb, c * lr, isBase); // keep the panel's own shading
      }`);
  };
  mat.customProgramCacheKey = () => 'livery-' + baseId;
}
function makeCar(team0, num, G2, mats, compound = 'M', hero = false, livery = null) {
  // a custom livery (career): the team's colours swapped for the player's own, for painting only
  const team = livery ? Object.assign({}, team0, livery, { id: team0.id + '~' + hashStr(JSON.stringify(livery)) }) : team0;
  const grp = new THREE.Group(), body = new THREE.Group(); grp.add(body);
  grp.scale.setScalar(CAR_SCALE); // drawn a touch larger than the physics footprint so it reads like the TV/game cars
  const matte = !!team.matte;
  // unlocked career finishes: chrome and gold are metallic mirrors of the main colour, carbon a dark satin weave
  const FIN = { chrome: { roughness: 0.12, metalness: 0.92, clearcoat: 1 }, gold: { roughness: 0.2, metalness: 0.88, clearcoat: 1 }, carbon: { roughness: 0.42, metalness: 0.2, clearcoat: 0.6 } }[team.finish] || null;
  // with the detailed car model loaded, the built-in body's wings, end plates, shoulders and arms are made hidden below:
  // they get one shared plain material instead of painted pictures nobody sees (less memory, a quicker race start)
  const modelCar = !!(GFX.models && GFX.models.car27), hidden = (GFX.hiddenMat = GFX.hiddenMat || new THREE.MeshBasicMaterial({ color: 0x222222 }));
  const paint = new THREE.MeshPhysicalMaterial(Object.assign({ map: liveryTexture(team, num, hero), normalMap: modelCar ? null : panelNormalMap(), normalScale: new THREE.Vector2(0.6, 0.6), roughness: matte ? 0.55 : 0.34, metalness: 0.05, clearcoat: matte ? 0.1 : 0.9, clearcoatRoughness: 0.06 }, FIN));
  const accent = new THREE.MeshPhysicalMaterial({ color: team.c2, roughness: matte ? 0.5 : 0.34, metalness: 0.05, clearcoat: matte ? 0.1 : 0.8 });
  let fwEndR = null;
  const mk = (geo, mat, cs = true, parent = body) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cs; m.receiveShadow = true; parent.add(m); return m; };
  for (const sd of [1, -1]) {
    const fwe = mk(G2.fwEnd[sd], modelCar ? hidden : endplateMaterial(team, 2.35, 3.03, 0.05, 0.35, sd < 0, false)); if (sd > 0) fwEndR = fwe;
    mk(G2.rwEnd[sd], modelCar ? hidden : endplateMaterial(team, -2.55, -1.98, 0.55, 1.1, sd < 0, true));
  }
  mk(G2.body, paint); mk(G2.pods, paint); mk(G2.fin, paint); mk(G2.carbon, mats.carbon); mk(G2.dark, mats.dark, false); mk(G2.accent, new THREE.MeshPhysicalMaterial({ color: team.c1, roughness: 0.3, clearcoat: 0.8 }));
  const mirrors = [1, -1].map((sd) => { const m = mk(G2.mirrorGlass, mats.mirrorGlass || mats.visor, false); m.position.set(0.818, 0.765, 0.56 * sd); return m; });
  const wPlain = modelCar ? hidden : wingMaterial(team, 'plain'), wFront = modelCar ? hidden : wingMaterial(team, 'front'), wRear = modelCar ? hidden : wingMaterial(team, 'rear');
  mk(G2.rwMain, wPlain); mk(G2.fwMain, wFront); mk(G2.fwFlap3, wPlain);
  mk(G2.exhaust, mats.exhaust, false);
  mk(G2.tcam, new THREE.MeshStandardMaterial({ color: team.drivers[0].num === num ? 0x111111 : 0xffd21f, roughness: 0.5 }));
  // active aero: front-wing flaps pivot near their leading edges, rear flaps as one assembly
  const fw = [];
  [[2.66, 0.155, G2.fwFlap1], [2.5, 0.225, G2.fwFlap2]].forEach(([x, y, geo]) => { const p = new THREE.Group(); p.position.set(x, y, 0); mk(geo, geo === G2.fwFlap1 ? wFront : wPlain, true, p); body.add(p); fw.push(p); });
  const flapPivot = new THREE.Group(); flapPivot.position.set(-2.31, 0.99, 0); body.add(flapPivot);
  mk(G2.rwFlap, wRear, true, flapPivot); flapPivot.rotation.z = -0.45;
  // the head sits on a neck pivot so it can lean with cornering load
  const head = new THREE.Group(); head.position.set(-0.08, 0.86, 0); body.add(head);
  const M = GFX.models;
  if (M) {
    const H = M.helmet;
    const dr = team.drivers.find((d) => d.num === num) || { code: team.id + num, num };
    const shell = new THREE.Mesh(H.shell, new THREE.MeshPhysicalMaterial({ map: driverHelmetTexture(team, dr), roughness: 0.2, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.04 })); shell.castShadow = true; head.add(shell);
    if (H.inner) head.add(new THREE.Mesh(H.inner, new THREE.MeshPhysicalMaterial({ color: team.c1, roughness: 0.25, clearcoat: 1 })));
    if (H.visor) head.add(new THREE.Mesh(H.visor, mats.visor));
    if (H.metal) head.add(new THREE.Mesh(H.metal, mats.rimLip || mats.rim));
    if (H.dark) head.add(new THREE.Mesh(H.dark, mats.dark));
  } else {
    const helmetMat = new THREE.MeshPhysicalMaterial({ map: helmetTexture(team, num), roughness: 0.18, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.04 });
    const helmet = new THREE.Mesh(G2.helmet, helmetMat); helmet.castShadow = true; head.add(helmet);
    head.add(new THREE.Mesh(G2.spoiler, mats.carbon)); head.add(new THREE.Mesh(G2.visor, mats.visor));
  }
  const hans = new THREE.Mesh(G2.hans, mats.carbon); hans.position.set(-0.08, 0.86, 0); body.add(hans);
  const shoulders = new THREE.Mesh(G2.shoulders, modelCar ? hidden : new THREE.MeshStandardMaterial({ map: suitTexture(team), roughness: 0.9 })); shoulders.position.set(-0.08, 0.86, 0); shoulders.castShadow = true; body.add(shoulders);
  const rainLight = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.06, 0.12), new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff0000, emissiveIntensity: 0 }));
  rainLight.position.set(-2.53, 0.33, 0); body.add(rainLight);
  // steering wheel, gloves and forearms (visible from every camera)
  const swTilt = new THREE.Group(); swTilt.position.set(0.4, 0.73, 0); swTilt.rotation.z = 0.28; body.add(swTilt);
  const swSpin = new THREE.Group(); swTilt.add(swSpin);
  const swSimple = [mk(G2.swSimple, mats.carbon, false, swSpin)];
  const suit = modelCar ? hidden : new THREE.MeshStandardMaterial({ map: suitTexture(team), roughness: 0.92 }), glove = new THREE.MeshStandardMaterial({ color: 0x1e2025, roughness: 0.8 });
  const arms = [];
  for (const sd of [1, -1]) {
    const hand = new THREE.Mesh(G2.fist[sd], glove); hand.position.set(-0.02, 0, 0.152 * sd); hand.rotation.x = 0.2 * sd; hand.castShadow = true; swSpin.add(hand); swSimple.push(hand);
    hand.add(new THREE.Mesh(G2.cuff[sd], accent));
    const fore = new THREE.Mesh(G2.limb, suit); body.add(fore);
    const upper = new THREE.Mesh(G2.upperArm, suit); body.add(upper);
    const shoulder = new THREE.Vector3(-0.12, 0.74, 0.19 * sd), elbow = new THREE.Vector3(0.1, 0.6, 0.25 * sd);
    const elb = new THREE.Mesh(G2.elbow, suit); elb.position.copy(elbow); body.add(elb);
    const d = elbow.clone().sub(shoulder); upper.position.copy(shoulder); upper.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()); upper.scale.set(1, d.length(), 1);
    arms.push({ hand, fore, upper, elbow, elb, sd });
  }
  const blob = new THREE.Mesh(G2.blob, mats.blob); blob.position.y = 0.01; blob.renderOrder = 1; grp.add(blob);
  const nutMat = new THREE.MeshStandardMaterial({ color: team.style === 'sf25' ? '#d0101e' : team.c2, metalness: 0.8, roughness: 0.3 });
  const wheels = [], steer = [], discs = [], blurs = [];
  [[1.7, 0.75, true], [1.7, -0.75, true], [-1.7, 0.7625, false], [-1.7, -0.7625, false]].forEach(([x, z, front]) => {
    const R = front ? 0.3525 : 0.355, w = front ? 0.28 : 0.375;
    const piv = new THREE.Group(); piv.position.set(x, R - 0.008, z); grp.add(piv);
    const wheel = new THREE.Group(); piv.add(wheel);
    // build each wheel with its outer face pointing away from the car
    const side = new THREE.Group(); if (z < 0) side.rotation.y = Math.PI; wheel.add(side);
    mk(front ? G2.tyreF : G2.tyreR, mats.tyre[compound] || mats.tyre.M, true, side);
    mk(front ? G2.rimF : G2.rimR, mats.rim, false, side);
    const lip = mk(G2.rimLip, mats.rimLip || mats.rim, false, side); lip.position.z = w / 2 - 0.016;
    const nut = new THREE.Mesh(G2.nut, nutMat); nut.position.z = w / 2 - 0.03; side.add(nut);
    const blur = new THREE.Mesh(G2.blurDisc, mats.rimBlur.clone()); blur.position.z = w / 2 - 0.02; blur.visible = false; side.add(blur); blurs.push(blur);
    const disc = new THREE.Mesh(G2.disc, mats.disc.clone()); disc.position.z = 0.02 * Math.sign(z); piv.add(disc); discs.push(disc);
    wheels.push(wheel); if (front) steer.push(piv);
  });
  // imported 2026 car body replaces the code-built bodywork (wheels, driver, wheel and mirrors stay)
  let modelBody = null;
  if (M && M.car27) {
    const keep = new Set([hans, shoulders, ...mirrors]);
    body.children.forEach((o) => { if (o.isMesh && !keep.has(o)) o.visible = false; });
    fw.forEach((p) => (p.visible = false)); flapPivot.visible = false;
    const C = M.car27, near = !(PHONE_GFX && !hero), L0 = near ? C.hq : C.game;
    const mats = { paint: car27Paint(team, num, team0.id, C.hq.paint, FIN), carbon: GFX.mats.carbon, metal: new THREE.MeshStandardMaterial({ color: 0x8d949b, metalness: 0.8, roughness: 0.35 }), glass: GFX.mats.visor,
      light: new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff1a1a, emissiveIntensity: 0.6 }), light2: new THREE.MeshStandardMaterial({ color: 0x777777, emissive: 0xffffff, emissiveIntensity: 0.3 }) };
    const parts = [];
    for (const k of Object.keys(C.hq)) { if (!mats[k]) continue; const mm = new THREE.Mesh(L0[k] || C.hq[k], mats[k]); mm.castShadow = mm.receiveShadow = k !== 'glass' && k !== 'light' && k !== 'light2'; mm.userData.lod = [C.hq[k], C.game[k] || C.hq[k]]; body.add(mm); parts.push(mm); }
    modelBody = parts.find((p) => p.material === mats.paint) || parts[0]; modelBody.userData.parts = parts;
    mirrors.forEach((m, k) => { m.position.set(0.55, 0.74, (k === 0 ? 1 : -1) * 0.5); m.scale.set(1, 1.2, 1.3); });
    // the 2027 body has no cockpit interior: a steering column from the wheel's hub forward and down into the nose, so
    // the wheel is fixed to something
    { const H = new THREE.Vector3(0.43, 0.725, 0), E = new THREE.Vector3(0.84, 0.6, 0), dir = E.clone().sub(H), len = dir.length();
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.034, len, 12), GFX.mats.carbon);
      col.position.copy(H).add(E).multiplyScalar(0.5); col.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      body.add(col); }

  }
  // imported driver replaces the simple shoulders, arms and fists (the fists stay as invisible grip targets)
  let avatar = null, sw = null;
  if (M) {
    avatar = makeAvatar(team, body); shoulders.visible = false;
    // a proper F1 wheel and gloves for every driver; the model's own bare hands are hidden
    sw = makeSteeringWheel(team, true); swSimple.forEach((o) => (o.visible = false)); swSpin.add(sw.g);
    if (!hero) bakeMerge(sw.g, sw.wrists); // other cars: the wheel and gloves as one shape (about 40 draws down to 1; the arms still aim at the wrists)
    if (avatar.hands) avatar.hands.visible = false;
    arms.forEach((a, i) => { a.fore.visible = a.upper.visible = false; if (a.elb) a.elb.visible = false; a.hand = sw.wrists[i]; a.hand.userData.wrist = true; });
  }
  const out = { sw, modelBody, fwParts: modelBody ? null : { end: fwEndR }, avatar, mirrors, grp, body, wheels, steer, flapPivot, fw, helmet: head, visor: hans, shoulders, rainLight, paint, discs, blurs, swTilt, swSpin, swSimple, arms, brakeT: 0 };
  if (typeof updateArms === 'function') updateArms(out); // pose the forearms onto the grips
  grp.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m && m.isMeshPhysicalMaterial && m.clearcoat >= 0.5) carPaintLook(m); });
  return out;
}
// the painted bodywork, like a TV shot: a soft rim of sky light on the edges (the car never merges into the road), more
// light from the sky on the side away from the sun (in a dark forest too), and shadows on the car that are deep but
// never black (a car under its own rear wing, or under a garage roof)
function carPaintLook(mat) {
  if (mat.userData.paintLook) return; mat.userData.paintLook = true;
  const prev = mat.onBeforeCompile, k0 = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace('? getShadow( directionalShadowMap[ i ]', '? 0.22 + 0.78 * getShadow( directionalShadowMap[ i ]'))
      // a reflection that ever holds an invalid value (NaN) must not black out the paint: drop it, keep the rest
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        #if defined( RE_IndirectSpecular )
          if (any(isnan(radiance)) || any(isinf(radiance))) radiance = vec3(0.0);
          #ifdef USE_CLEARCOAT
            if (any(isnan(clearcoatRadiance)) || any(isinf(clearcoatRadiance))) clearcoatRadiance = vec3(0.0);
          #endif
        #endif
        #if defined( RE_IndirectDiffuse )
          if (any(isnan(iblIrradiance)) || any(isinf(iblIrradiance))) iblIrradiance = vec3(0.0);
        #endif`)
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n#if NUM_HEMI_LIGHTS > 0\n reflectedLight.indirectDiffuse += BRDF_Lambert(material.diffuseColor) * getHemisphereLightIrradiance(hemisphereLights[0], geometryNormal) * 0.9; // sky fill: the side away from the sun keeps its colour (follows day, dusk, night)\n#endif')
      .replace('#include <opaque_fragment>', 'outgoingLight += vec3(0.62, 0.7, 0.8) * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0) * 0.16;\n#include <opaque_fragment>');
  };
  mat.customProgramCacheKey = () => k0 + '|paint';
}

// detailed 2026-style F1 steering wheel: carbon faceplate, rubber grips, shift-light
// LEDs, central screen, labelled buttons, three rotaries, thumbwheels, paddles.
// Built in a front view (x right, y up, +z toward the driver), then turned to face -x.
// a racing glove gripping a vertical bar at the origin: palm behind, four fingers
// curled around the front, thumb resting on the wheel face (x toward the outside = sd)
function makeGlove(sd, team) {
  const g = new THREE.Group();
  const leather = new THREE.MeshStandardMaterial({ color: 0x23252b, roughness: 0.85 });
  const accent = new THREE.MeshStandardMaterial({ color: team.c2, roughness: 0.7 });
  const palm = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 14).scale(0.03, 0.052, 0.024), leather); palm.position.set(0.022 * sd, 0.0, -0.014); g.add(palm);
  for (let k = 0; k < 4; k++) {
    const y = 0.034 - k * 0.021, len = k === 3 ? 0.8 : 1, pts = [];
    for (let a = -1.9; a <= 1.9 * len; a += 0.25) pts.push(new THREE.Vector3(Math.cos(a) * 0.031 * sd, y - k * 0.001, Math.sin(a) * 0.031));
    const f = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, k === 3 ? 0.0085 : 0.0098, 8, false), leather); g.add(f);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(k === 3 ? 0.0085 : 0.0098, 10, 8), leather); tip.position.copy(pts[pts.length - 1]); g.add(tip);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.035, 4, 10), leather); thumb.position.set(-0.012 * sd, 0.046, 0.03); thumb.rotation.z = (Math.PI / 2 - 0.5) * sd; thumb.rotation.y = 0.3 * sd; g.add(thumb);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.036, 0.05, 16), accent); cuff.position.set(0.032 * sd, -0.05, 0.03); cuff.rotation.set(0.9, 0, 0.5 * sd); g.add(cuff);
  const wrist = new THREE.Object3D(); wrist.position.set(0.04 * sd, -0.065, 0.055); g.add(wrist); g.userData.wrist = wrist;
  return g;
}
// shadow stand-in for a detailed shape: its corners welded on a grid finer than a shadow-map texel (vertex clustering),
// so the shadow looks the same while the shadow pass draws a fraction of the triangles. Made once per shape and cell size;
// null when it would not save much
const SHADOW_GEO = new WeakMap();
function shadowGeo(g, cell) {
  const had = SHADOW_GEO.get(g); if (had && had.cell === cell) return had.geo;
  const P = g.attributes.position, n = P.count, I = g.index ? g.index.array : null, nT = (I ? I.length : n) / 3;
  const ids = new Int32Array(n), keys = new Map(), acc = [];
  for (let i = 0; i < n; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i), k = ((Math.round(x / cell) + 4096) * 8192 + (Math.round(y / cell) + 4096)) * 8192 + (Math.round(z / cell) + 4096);
    let c = keys.get(k); if (c === undefined) { c = keys.size; keys.set(k, c); acc.push(0, 0, 0, 0); }
    ids[i] = c; acc[c * 4] += x; acc[c * 4 + 1] += y; acc[c * 4 + 2] += z; acc[c * 4 + 3]++;
  }
  const idx = [];
  for (let t = 0; t < nT; t++) { const a = ids[I ? I[t * 3] : t * 3], b = ids[I ? I[t * 3 + 1] : t * 3 + 1], c = ids[I ? I[t * 3 + 2] : t * 3 + 2]; if (a !== b && b !== c && a !== c) idx.push(a, b, c); }
  let geo = null;
  if (idx.length / 3 < nT * 0.85) {
    const pos = new Float32Array(keys.size * 3); for (let c = 0; c < keys.size; c++) { const w = acc[c * 4 + 3]; pos[c * 3] = acc[c * 4] / w; pos[c * 3 + 1] = acc[c * 4 + 1] / w; pos[c * 3 + 2] = acc[c * 4 + 2] / w; }
    geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx);
    if (!g.boundingSphere) g.computeBoundingSphere(); geo.boundingSphere = g.boundingSphere.clone();
  }
  SHADOW_GEO.set(g, { cell, geo });
  return geo;
}
// ---- far rivals ------------------------------------------------------------------------------------
// a rival whose details are smaller than a pixel is drawn as two light shapes instead of about fifteen detailed ones: its
// painted body (the same paint material: the livery is worked out from the position on the car, so it carries over) and
// one shape with everything else (carbon, metal, glass, lights, wheels) in plain colours, shared by all cars on the same
// tyres. About 3,500 triangles instead of 33,000. The shapes come from tools/prep_car_far.mjs (within 3 cm of the real ones)
const FAR_REST = new Map(), FAR_PX = 0.05; // used once a pixel covers more than this (metres)
// a tyre's average colour ring by ring: v runs across the tyre (see the tyre shapes), u around it
function tyreRings(map) {
  const c = document.createElement('canvas'); c.width = 32; c.height = 128; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(map.image, 0, 0, 32, 128);
  const d = g.getImageData(0, 0, 32, 128).data, col = new THREE.Color();
  return (v) => { const y = Math.min(127, Math.max(0, Math.round((map.flipY ? 1 - v : v) * 127))), a = [0, 0, 0]; for (let x = 0; x < 32; x++) { const o = (y * 32 + x) * 4; col.setRGB(d[o] / 255, d[o + 1] / 255, d[o + 2] / 255, THREE.SRGBColorSpace); a[0] += col.r / 32; a[1] += col.g / 32; a[2] += col.b / 32; } return a; };
}
function farRest(m) {
  const G = GFX.geo, isTyre = (o) => o.isMesh && (o.geometry === G.tyreF || o.geometry === G.tyreR); let tyre = null; m.wheels[0].traverse((o) => { if (isTyre(o)) tyre = o; });
  const key = tyre ? tyre.material.uuid : '-'; if (FAR_REST.has(key)) return FAR_REST.get(key);
  const list = [], paint = (g, f) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) a.set(f(i), i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
  const F = GFX.models.car27.far, RGB = (h, k = 1) => { const c = new THREE.Color(h).multiplyScalar(k); return [c.r, c.g, c.b]; };
  const looks = { carbon: RGB(0x1c1d20), metal: RGB(0x6c7278), glass: RGB(0x0c0f14), light: RGB(0xff1a1a, 0.6), light2: RGB(0xffffff, 0.35) };
  for (const k of Object.keys(F)) if (looks[k]) { const g = new THREE.BufferGeometry(); g.setAttribute('position', F[k].attributes.position.clone()); g.setAttribute('normal', F[k].attributes.normal.clone()); g.setIndex(F[k].index.clone()); list.push(paint(g, () => looks[k])); }
  // the wheels: a 14-sided tyre with the real one's rings of colour (the compound's band too) and a rim face
  m.body.updateWorldMatrix(true, false); const inv = m.body.matrixWorld.clone().invert(), ring = tyre && tyreRings(tyre.material.map), rim = RGB(0x33363b);
  for (const w of m.wheels) { w.updateWorldMatrix(true, true); w.traverse((o) => { if (!isTyre(o)) return;
    const g0 = o.geometry; if (!g0.boundingBox) g0.computeBoundingBox(); const R = g0.boundingBox.max.x, h = g0.boundingBox.max.z, p0 = g0.attributes.position; let r0 = R; for (let i = 0; i < p0.count; i++) r0 = Math.min(r0, Math.hypot(p0.getX(i), p0.getY(i)));
    const q = (R - r0) / 3, prof = [[0.001, h - 0.05, null], [r0, h - 0.03, null], [r0 + q, h, 0.233], [r0 + 2 * q, h, 0.117], [R - 0.012, h - 0.012, 0.36], [R, 0, 0.5], [R - 0.012, 0.012 - h, 0.64], [r0, 0.03 - h, 0.7]];
    const g = new THREE.LatheGeometry(prof.map(([r, z]) => new THREE.Vector2(r, z)), 14).rotateX(Math.PI / 2), np = prof.length; g.deleteAttribute('uv'); const cols = prof.map(([, , v]) => (v === null ? rim : ring ? ring(v) : RGB(0x101012)));
    list.push(paint(g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)), (i) => cols[i % np])); }); }
  const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose()); FAR_REST.set(key, geo); return geo;
}
// give a rival its light stand-in (hidden until it is far away)
function addFarCar(m) {
  const F = GFX.models && GFX.models.car27 && GFX.models.car27.far; if (!F || !F.paint || !m.modelBody) return;
  GFX.farMat = GFX.farMat || new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1 });
  const paint = new THREE.Mesh(F.paint, m.modelBody.material), rest = new THREE.Mesh(farRest(m), GFX.farMat);
  for (const o of [paint, rest]) { o.visible = false; o.castShadow = o.receiveShadow = true; m.body.add(o); }
  m.farCar = { paint, rest, on: false, hide: [...m.modelBody.userData.parts, ...m.wheels.map((w) => w.parent)] };
}
function showFarCar(m, on) {
  const F = m.farCar; if (F.on === on) return; F.on = on;
  if (on) { F.paint.material = m.modelBody.material; F.rest.geometry = farRest(m); } // (other tyres since the last time)
  F.paint.visible = F.rest.visible = on; for (const o of F.hide) o.visible = !on;
}
// merge the still parts under root that look the same (same kind of material, colour, finish, texture) into one mesh per
// look, keeping the real materials: the player's steering wheel was ~50 draws (each button had its own copy of the same
// dark plastic), every frame, in every camera. skipMats: materials changed while racing (shift lights); skipObjs: parts
// that move (rotaries); keep: objects that must stay in the tree (the wrists the arms reach for)
function mergeByLook(root, { skipMats = [], skipObjs = [], keep = [] } = {}) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), groups = new Map(), sm = new Set(skipMats), so = new Set(skipObjs);
  const sig = (m) => [m.type, m.color && m.color.getHex(), m.roughness, m.metalness, m.emissive && m.emissive.getHex(), m.emissiveIntensity, m.map && m.map.uuid, m.normalMap && m.normalMap.uuid, m.side, m.clearcoat, m.vertexColors, m.flatShading, m.envMapIntensity, m.opacity].join('|');
  root.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || !o.visible || o.morphTargetInfluences) return;
    for (let p = o; p && p !== root; p = p.parent) if (so.has(p) || (p !== o && !p.visible)) return;
    const m = o.material; if (!m || Array.isArray(m) || m.transparent || sm.has(m) || (m.map && m.map.isCanvasTexture) || m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return;
    const k = sig(m) + '|' + Object.keys(o.geometry.attributes).filter((a) => a === 'position' || a === 'normal' || a === 'uv').sort().join(',');
    let L = groups.get(k); if (!L) groups.set(k, (L = [])); L.push(o);
  });
  const hold = new Set(); for (const k of keep) for (let p = k; p && p !== root; p = p.parent) hold.add(p);
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const names = ['position', 'normal', 'uv'].filter((a) => list.every((o) => o.geometry.attributes[a]));
    const geos = list.map((o) => { const g0 = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone(); for (const a of Object.keys(g0.attributes)) if (!names.includes(a)) g0.deleteAttribute(a); g0.morphAttributes = {}; g0.clearGroups(); return g0.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)); });
    let merged = null; try { merged = mergeGeometries(geos, false); } catch (e) { merged = null; }
    geos.forEach((g0) => g0.dispose()); if (!merged) continue;
    const mesh = new THREE.Mesh(merged, list[0].material);
    mesh.castShadow = list.some((o) => o.castShadow); mesh.receiveShadow = list.some((o) => o.receiveShadow); root.add(mesh);
    for (const o of list) { if (hold.has(o)) { o.visible = false; continue; } if (o.parent) o.parent.remove(o); if (o.geometry !== merged) o.geometry.dispose(); }
  }
  const empty = (o) => { for (const c of o.children.slice()) empty(c); if (o !== root && !hold.has(o) && !so.has(o) && !o.children.length && !o.isMesh && o.parent) o.parent.remove(o); };
  empty(root);
}
// weld every still part under a group into one shape (each part keeps its colour, baked into the vertices): one draw
// instead of dozens. Used for the other cars' steering wheels, which nobody sees up close. The original parts stay in
// the hierarchy, hidden, so anything that aims at them (the arms at the wrists) still works.
// keep: objects that must stay in the tree (something aims at them); every other merged part is taken out of the scene
// graph, so it costs nothing per frame (a rival car's wheel was 80 hidden objects)
function bakeMerge(root, keep = []) {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), parts = [], merged = [];
  root.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || !o.visible) return;
    for (let p = o.parent; p && p !== root; p = p.parent) if (!p.visible) return;
    const m = o.material; if (!m || Array.isArray(m) || m.transparent || (m.map && m.map.isCanvasTexture)) return; // live screens stay as they are
    const base = new THREE.Color(m.map ? 0x1d1f23 : m.color ? m.color.getHex() : 0xffffff); // textured parts are the carbon
    if (m.emissive && m.emissiveIntensity) base.add(m.emissive.clone().multiplyScalar(Math.min(1, m.emissiveIntensity * 0.4)));
    const im = new THREE.Matrix4(), ic = new THREE.Color();
    for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) { // an instanced set (the shift lights): each one in place
      const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      if (!g.attributes.normal) g.computeVertexNormals();
      const mw = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
      if (o.isInstancedMesh) { o.getMatrixAt(i, im); mw.multiply(im); }
      g.applyMatrix4(mw);
      const c = o.isInstancedMesh && o.instanceColor ? base.clone().multiply(ic.fromArray(o.instanceColor.array, i * 3)) : base;
      const n = g.attributes.position.count, col = new Float32Array(n * 3); for (let j = 0; j < n; j++) { col[j * 3] = c.r; col[j * 3 + 1] = c.g; col[j * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3)); parts.push(g);
    }
    o.visible = false; merged.push(o);
  });
  if (!parts.length) return null;
  const mesh = new THREE.Mesh(mergeGeometries(parts, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 }));
  parts.forEach((g) => g.dispose()); root.add(mesh);
  // prune: the merged parts (unless they hold something to keep), then any group left empty
  const hold = new Set(); for (const k of keep) for (let p = k; p && p !== root; p = p.parent) hold.add(p);
  for (const o of merged) if (!hold.has(o) && o.parent) o.parent.remove(o);
  const empty = (o) => { for (const c of o.children.slice()) empty(c); if (o !== root && o !== mesh && !hold.has(o) && !o.children.length && !o.isMesh && o.parent) o.parent.remove(o); };
  empty(root);
  return mesh;
}
function makeSteeringWheel(team, lite = false) {
  const g = new THREE.Group(), face = new THREE.Group(); face.rotation.y = -Math.PI / 2; g.add(face);
  const carbonM = new THREE.MeshPhysicalMaterial({ map: rep(GFX.tex.carbon.albedo, 3, 3), roughness: 0.35, metalness: 0.1, clearcoat: 0.8, clearcoatRoughness: 0.1 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.97 });
  const alu = new THREE.MeshStandardMaterial({ color: 0xb8bec6, metalness: 0.95, roughness: 0.28 });
  // faceplate outline
  const s = new THREE.Shape();
  [[-0.1, 0.074], [0.1, 0.074], [0.118, 0.066], [0.126, 0.045], [0.118, -0.035], [0.1, -0.066], [0.06, -0.078], [-0.06, -0.078], [-0.1, -0.066], [-0.118, -0.035], [-0.126, 0.045], [-0.118, 0.066]].forEach((p, i) => (i ? s.lineTo(p[0], p[1]) : s.moveTo(p[0], p[1])));
  const plateG = new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 3, curveSegments: 6 });
  face.add(new THREE.Mesh(plateG, carbonM));
  const zf = 0.0245; // front surface
  // grips, with gloved hands wrapped around them
  const wrists = [];
  for (const sd of [1, -1]) {
    const grip = new THREE.Mesh(new THREE.CapsuleGeometry(0.021, 0.085, 6, 14), rubber); grip.position.set(0.143 * sd, -0.008, 0.008); grip.rotation.z = -0.16 * sd; face.add(grip);
    const hand = makeGlove(sd, team); hand.position.copy(grip.position); hand.rotation.z = grip.rotation.z; face.add(hand);
    wrists.push(hand.userData.wrist);
    // shift / clutch paddles behind the wheel
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.05, 0.004), carbonM); pad.position.set(0.1 * sd, 0.02, -0.02); pad.rotation.z = 0.25 * sd; face.add(pad);
    const clutch = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.035, 0.004), carbonM); clutch.position.set(0.085 * sd, -0.04, -0.024); clutch.rotation.z = -0.2 * sd; face.add(clutch);
    // thumbwheels by the grips
    const tw = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.008, 18), alu); tw.rotation.z = Math.PI / 2; tw.position.set(0.112 * sd, 0.052, zf + 0.004); face.add(tw);
  }
  // quick-release hub
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.034, 0.05, 20).rotateX(Math.PI / 2), alu); hub.position.z = -0.03; face.add(hub);
  // printed labels and graphics on the faceplate
  GFX.wheelLabels = GFX.wheelLabels || {};
  // the button labels are only legible from the cockpit: other cars' wheels get a plain face
  const labels = lite ? memoTex('clear', () => canvasTex(4, 4, (g) => g.clearRect(0, 0, 4, 4))) : GFX.wheelLabels[team.id + team.name] || (GFX.wheelLabels[team.id + team.name] = canvasTex(1024, 560, (c, w, h) => {
    c.clearRect(0, 0, w, h);
    const X = (x) => (x / 0.256 + 0.5) * w, Y = (y) => (0.5 - y / 0.15) * h;
    c.fillStyle = '#e9edf2'; c.font = '700 22px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const lab = [['PL', -0.085, 0.043], ['N', -0.085, 0.017], ['RADIO', -0.085, -0.009], ['OT', 0.085, 0.043], ['BB+', 0.085, 0.017], ['BB−', 0.085, -0.009], ['OK', -0.07, -0.072], ['MARK', 0.07, -0.072], ['ERS', -0.034, -0.03], ['STRAT', 0, -0.03], ['DIFF', 0.034, -0.03]];
    lab.forEach(([t, x, y]) => c.fillText(t, X(x), Y(y + (Math.abs(x) > 0.05 && y > -0.06 ? 0.012 : 0.0))));
    c.strokeStyle = team.c2; c.lineWidth = 6; c.beginPath(); c.moveTo(X(-0.06), Y(0.07)); c.lineTo(X(0.06), Y(0.07)); c.stroke();
    c.fillStyle = team.c1; c.font = '800 20px "Saira Condensed", Arial'; c.fillText(team.name.toUpperCase(), X(0), Y(-0.062));
  }, { clamp: true }));
  labels.userData.keep = true;
  const lp = new THREE.Mesh(new THREE.PlaneGeometry(0.256, 0.15), new THREE.MeshBasicMaterial({ map: labels, transparent: true, depthWrite: false }));
  lp.position.z = zf + 0.0006; face.add(lp);
  // screen
  const canvas = document.createElement('canvas'); canvas.width = lite ? 4 : 512; canvas.height = lite ? 2 : 256;
  const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
  if (lite) { const c2 = canvas.getContext('2d'); c2.fillStyle = '#0a1a10'; c2.fillRect(0, 0, 4, 2); }
  const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.058, 0.006), new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.4 })); bezel.position.set(0, 0.016, zf + 0.002); face.add(bezel);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.05), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })); screen.position.set(0, 0.016, zf + 0.0055); face.add(screen);
  // shift-light LEDs: 15 across the top, 3 flag lights each side
  const leds = [], ledGeo = new THREE.CylinderGeometry(0.0034, 0.0034, 0.004, 12).rotateX(Math.PI / 2);
  const ledColors = [...Array(15)].map((_, k) => (k < 5 ? 0x22ff55 : k < 10 ? 0xff2222 : 0x3366ff));
  // the 15 shift lights and 6 flag lights: one instanced draw (was 21), each light's colour set when it changes; the race
  // code sets .emissiveIntensity on each light as before (0 = off, dark; above 1 glows into the bloom)
  const ledM = new THREE.InstancedMesh(ledGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), 21), lc = new THREE.Color(), lm4 = new THREE.Matrix4();
  const light = (k, x, y, hex) => {
    lm4.makeTranslation(x, y, zf + 0.002); ledM.setMatrixAt(k, lm4); ledM.setColorAt(k, lc.setHex(0x111111));
    let cur = 0; return { get emissiveIntensity() { return cur; }, set emissiveIntensity(v) { if (v === cur) return; cur = v; ledM.setColorAt(k, v > 0 ? lc.setHex(hex).multiplyScalar(v) : lc.setHex(0x111111)); ledM.instanceColor.needsUpdate = true; } };
  };
  for (let k = 0; k < 15; k++) leds.push(light(k, -0.07 + k * 0.01, 0.061, ledColors[k]));
  const flags = [];
  for (const sd of [1, -1]) for (let k = 0; k < 3; k++) flags.push(light(15 + flags.length, 0.105 * sd, 0.03 - k * 0.011, 0xb46bff));
  ledM.computeBoundingSphere(); face.add(ledM);
  // buttons
  const btn = (x, y, col, r = 0.0065) => { const b = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.006, 16).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: col, roughness: 0.35 })); b.position.set(x, y, zf + 0.003); face.add(b); };
  btn(-0.085, 0.043, 0xf2f2f2); btn(-0.085, 0.017, 0xf6c400); btn(-0.085, -0.009, 0x1e88e5); btn(0.085, 0.043, 0xb46bff); btn(0.085, 0.017, 0x2b2b2b); btn(0.085, -0.009, 0x2b2b2b);
  btn(-0.07, -0.06, 0x2bd46a, 0.0075); btn(0.07, -0.06, 0xff7a00, 0.0075);
  // three rotaries with knurled caps and a white pointer
  const rotaries = [];
  for (const x of [-0.034, 0, 0.034]) {
    const r = new THREE.Group(); r.position.set(x, -0.043, zf + 0.004); face.add(r);
    r.add(new THREE.Mesh(new THREE.CylinderGeometry(0.0095, 0.0105, 0.012, 14).rotateX(Math.PI / 2), alu));
    const ptr = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.008, 0.002), new THREE.MeshBasicMaterial({ color: 0xffffff })); ptr.position.set(0, 0.004, 0.0065); r.add(ptr);
    rotaries.push(r);
  }
  return { g, canvas, tex, leds, flags, rotaries, wrists };
}

// tyre material: vertices pushed below the road are flattened onto it and
// bulged sideways, giving a loaded contact patch and sidewall bulge
function tyreMaterial(map) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
      vec4 wpT = modelMatrix * vec4(transformed, 1.0);
      // the road under this wheel is its centre less the loaded radius (not y = 0: on a circuit that dips below zero,
      // the whole tyre used to be squashed flat onto y = 0 and smeared along the axle, drawn as long dark lines in the sky)
      float gnd = modelMatrix[3].y - 0.346 + 0.006, pen = gnd - wpT.y;
      if (pen > 0.0) {
        vec3 axle = normalize(modelMatrix[2].xyz);
        float sideSign = sign(dot(wpT.xyz - modelMatrix[3].xyz, axle));
        wpT.y = gnd; wpT.xyz += axle * sideSign * pen * 0.9;
      }
      vec4 mvPosition = viewMatrix * wpT;
      gl_Position = projectionMatrix * mvPosition;`);
  };
  return m;
}
