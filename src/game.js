// ==== Game: menus, session loop, cameras, HUD ===============================
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const fmtTime = (t) => { if (!isFinite(t) || t <= 0) return '--:--.---'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(3).padStart(6, '0')}`; };
const fmtGap = (g) => (g >= 0 ? '+' : '-') + Math.abs(g).toFixed(3);
const QUALITY = ['Low', 'Medium', 'High', 'Ultra'];

const DEFAULTS = {
  mode: 'race', compound: 'M', track: 'parco', team: 'ardent', driver: 'PRI', laps: 5, opponents: 21, aiPace: 0.96, grid: 'mid', formation: 'drive',
  tc: 2, abs: true, autoGear: true, steerAssist: true, wheelAssist: false, aeroAuto: true, line: 'corners',
  quality: 2, fov: 56, touch: 'auto', touchSteer: 'buttons', tiltInvert: false, touchSens: 1, touchSize: 'M', touchLayout: 'split', analogPedals: true, haptics: true, touchAssist: true, mirrors: true, volume: 0.7, autoRes: false, showPerf: false, rumbleLevel: 'strong', sfx: 1, voiceVol: 0.9, stab: 1, engineSound: 'v8', brakeAssist: false, damage: 'real', mouseSteer: 'grab', mouseSens: 1, tod: 'auto', heat: false, lens: true, mwHints: 0, weekend: 'race', pracLen: 10, ao: true, triggerRumble: true, wheelFfb: 0.7, wheelDamp: 0.3, wheelInvert: false, setupWing: 0, setupBias: 56, setupPress: 'mid', setupGear: 'mid', radio: 'voice', traffic: 0, weather: 'dry', units: 'kmh', camera: 'cockpit', deadzone: 0.06, linearity: 1.4, hud: 'auto',
};
const IS_TOUCH = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const IS_PHONE = IS_TOUCH && Math.min(screen.width, screen.height) < 600;
// touch devices start with fewer rivals and the chase camera; saved choices still win
if (IS_TOUCH) Object.assign(DEFAULTS, { quality: 2, opponents: IS_PHONE ? 11 : 15, camera: 'chase', mirrors: false, fov: 60, ao: false }); // phones and tablets: no contact-shadow pass (it draws the whole scene twice)
const settings = Object.assign({}, DEFAULTS, store.get('settings', {}));
// v2: arrow buttons became the default phone steering
if ((settings.v || 1) < 2) { settings.touchSteer = 'buttons'; settings.v = 2; }
// v3: High graphics by default everywhere, music from a YouTube playlist
delete settings.music; delete settings.musicRace; delete settings.musicSource; delete settings.ytUrl; delete settings.ytList; // the music options were removed
if (settings.v < 3) { settings.quality = 2; settings.v = 3; }
if (settings.v < 4) { settings.quality = Math.max(2, settings.quality); settings.autoRes = false; settings.v = 4; }
if (settings.v < 5) settings.v = 5;
if (settings.v < 6) { if (!IS_TOUCH && settings.quality === 3) settings.quality = 2; settings.v = 6; } // High by default: smooth first
if (settings.v < 7) { if (settings.stab === undefined || settings.v < 7) settings.stab = 1; settings.v = 7; } // light stability control for everyone who had none // image quality first: undo automatic step-downs
if (settings.v < 8) { if (IS_TOUCH && settings.quality === 1 && settings.autoRes) { settings.quality = 2; } settings.v = 8; } // undo the automatic drop to Medium after the memory crash (fixed)
if (settings.v < 10) { settings.heat = false; } // the exhaust heat shimmer sits mid-screen in the chase view: off unless chosen
if (settings.v < 9) { if (settings.brakeAssist && settings.stab === 2 && settings.tc === 2) settings.damage = 'visual'; settings.v = 9; } // car damage arrives: beginners see it without it changing the handling
if (settings.v < 10) settings.v = 10;
const saveSettings = () => store.set('settings', settings);

const App = {
  trackCache: {},
  init() {
    const canvas = $('#view');
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true /* Low draws straight to the screen: smooth edges there too */, powerPreference: 'high-performance', stencil: false }); }
    catch (e) { $('#menu-error').hidden = false; $('#menu-error').textContent = 'WebGL is not available in this browser, so the 3D view cannot start.'; return; }
    this.renderer = renderer;
    // which graphics chip the browser draws with: a software renderer (hardware acceleration off, or the driver
    // blocked) runs the 3D on the processor and is around ten times slower
    try {
      const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpu = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
    } catch (e) { this.gpu = ''; }
    this.softGPU = /swiftshader|llvmpipe|softpipe|basic render|software|microsoft basic|remote display|remote desktop|\brdp\b|indirect display/i.test(this.gpu);
    this.weakGPU = !this.softGPU && /intel/i.test(this.gpu) && !/\barc\b/i.test(this.gpu); // graphics built into the processor
    this.remoteGPU = /remote display|remote desktop|\brdp\b|indirect display/i.test(this.gpu);
    this.gpuName = this.gpu.replace(/^ANGLE \((.*)\)$/, '$1').replace(/Direct3D.*$|\(0x[0-9a-f]+\)|vs_\d_\d.*$/gi, '').replace(/,\s*$/, '').split(',').slice(-1)[0].trim().slice(0, 48);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.86;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // the shadow pass draws the cars' detailed parts as their simplified stand-ins (a rival's body ~23k triangles -> a few
    // thousand, a helmet 17k -> a few hundred): the shadow can't show the difference
    { const SM = renderer.shadowMap, smr = SM.render.bind(SM); SM.render = (lights, scene, cam) => {
      if (!SM.enabled || (!SM.autoUpdate && !SM.needsUpdate) || !SHADOW_SWAP.size) return smr(lights, scene, cam);
      const sw = [], cell = this.shadowCell || 0.035;
      for (const o of SHADOW_SWAP) if (o.castShadow && o.parent) { const g = shadowGeo(o.geometry, cell); if (g) { sw.push(o, o.geometry); o.geometry = g; } }
      try { smr(lights, scene, cam); } finally { for (let i = 0; i < sw.length; i += 2) sw[i].geometry = sw[i + 1]; }
    }; }
    GFX.maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), (IS_TOUCH ? [2, 4, 8, 16] : [2, 4, 16, 16])[settings.quality] || 16); // fewer texture samples on Low/Medium
    GFX.tex = makeTextures();
    GFX.geo = makeCarGeometries();
    GFX.wind = { value: 0 };
    // grass tuft: three crossed blade cards with upward normals so they light like the ground
    GFX.grassTuft = mergeGeos([0, 1, 2].map((k) => new THREE.PlaneGeometry(0.75, 0.34).translate(0, 0.17, 0).rotateY((k * Math.PI) / 3)));
    { const nn = GFX.grassTuft.attributes.normal; for (let i = 0; i < nn.count; i++) nn.setXYZ(i, 0, 1, 0); }
    GFX.grassMat = new THREE.MeshStandardMaterial({ map: GFX.tex.grassBlades, alphaTest: 0.3, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 1 });
    windify(GFX.grassMat, 0.25, 0.05, { noFlip: true });
    // tufts thin out with distance (fewer blades survive the cut-out), so the edge of the grass never pops
    { const ob = GFX.grassMat.onBeforeCompile; GFX.grassMat.onBeforeCompile = (sh, r) => { ob(sh, r);
      sh.vertexShader = 'varying float vGd;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vGd = -mvPosition.z;');
      sh.fragmentShader = 'varying float vGd;\n' + sh.fragmentShader.replace('#include <alphatest_fragment>', 'diffuseColor.a *= 1.0 - 0.75 * smoothstep(38.0, 70.0, vGd);\n#include <alphatest_fragment>'); };
      GFX.grassMat.customProgramCacheKey = () => 'grassFade'; }
    GFX.flagGeo = new THREE.PlaneGeometry(1.8, 1.1, 12, 4).translate(0.9, -0.55, 0);
    const tx = GFX.tex;
    GFX.mats = {
      carbon: new THREE.MeshPhysicalMaterial({ map: rep(tx.carbon.albedo, 9, 9), roughness: 0.42, metalness: 0.1, clearcoat: 0.45, clearcoatRoughness: 0.15 }),
      dark: new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.9 }),
      tyre: { S: tyreMaterial(tx.tyre.S), M: tyreMaterial(tx.tyre.M), H: tyreMaterial(tx.tyre.H) },
      rimBlur: new THREE.MeshStandardMaterial({ map: tx.rimBlur, transparent: true, opacity: 0, roughness: 0.4, metalness: 0.6, depthWrite: false }),
      rim: new THREE.MeshStandardMaterial({ color: 0x6b7078, roughness: 0.36, metalness: 0.9, side: THREE.DoubleSide }),
      rimLip: new THREE.MeshStandardMaterial({ color: 0xc9ccd1, roughness: 0.18, metalness: 1 }),
      exhaust: new THREE.MeshStandardMaterial({ color: 0x8a7560, roughness: 0.28, metalness: 1, side: THREE.DoubleSide }),
      disc: new THREE.MeshStandardMaterial({ color: 0x333333, roughness: 0.6, emissive: 0xff5a10, emissiveIntensity: 0 }),
      blob: new THREE.MeshBasicMaterial({ map: tx.blob, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -32 }),
      visor: new THREE.MeshPhysicalMaterial({ color: 0x0c0f14, roughness: 0.04, metalness: 0.95, clearcoat: 1, iridescence: 0.6 }),
      mirrorGlass: new THREE.MeshStandardMaterial({ color: 0x9fb0c2, emissive: 0x3a4655, roughness: 0.15, metalness: 0.55 }),
    };
    this.scene = new THREE.Scene();
    // part positions are worked out once per frame, by whichever view draws first. three.js would otherwise walk every
    // object in the scene again for each view (the picture, the contact shadows, the paint reflection, the mirrors)
    this.scene.matrixWorldAutoUpdate = false; this.posed = false;
    { const rr = renderer.render.bind(renderer); renderer.render = (sc, cam) => { if (sc === this.scene && !(this.inFrame && this.posed)) { sc.updateMatrixWorld(); this.posed = true; } rr(sc, cam); }; }
    this.camera = new THREE.PerspectiveCamera(settings.fov, 1, 0.08, 30000);
    this.input = new Input(); this.audio = new AudioEngine(); this.audio.bankId = settings.engineSound;
    // browsers only allow sound after a tap or key press: start the menu music on the first one
    const wake = () => { applyAudioSession(); this.audio.fxVol = settings.sfx ?? 1; this.audio.start(); this.audio.setVolume(settings.volume); };
    // unlock on every kind of gesture until the audio is really running (iOS only accepts touchend/click)
    const unlock = () => { wake(); if (this.audio.ctx && this.audio.ctx.state === 'running') ['pointerdown', 'touchend', 'click', 'keydown'].forEach((e) => removeEventListener(e, unlock, true)); };
    ['pointerdown', 'touchend', 'click', 'keydown'].forEach((e) => addEventListener(e, unlock, true));
    // coming back to the app after switching away: resume the audio
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.audio.ctx) { this.audio.ctx.resume(); applyAudioSession(); } });
    this.particles = new Particles(this.scene);
    this.hdriCache = {};
    this.setupComposer();
    addEventListener('resize', () => { this.resize(); if (!this.session && typeof Menu !== 'undefined') { clearTimeout(this.fitT); this.fitT = setTimeout(() => Menu.sync(), 150); } }); this.resize();
    this.setupOrbit();
    // moved to a monitor with different scaling: no resize event in every browser, so watch the pixel ratio itself
    const watchDpr = () => { try { matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { this.resize(); watchDpr(); }, { once: true }); } catch (e) { /* older browsers */ } };
    watchDpr();
    Menu.init();
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
    crashCheck();
    this.preview(settings.track);
    setTimeout(() => this.loadHQ(), 2500);
  },
  // post-processing chain per quality: AO (High+), bloom, filmic output, SMAA
  setupComposer() {
    const q = settings.quality, r = this.renderer;
    if (this.composer) { this.composer.dispose && this.composer.dispose(); this.composer = null; }
    if (q === 0) return;
    // multisampled render target: hardware edge smoothing that stays steady in motion (2x on Medium, 4x on High/Ultra)
    const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: q >= 2 ? 4 : 2 });
    const comp = new EffectComposer(r, rt);
    comp.addPass(new RenderPass(this.scene, this.camera));
    this.ao = null;
    if (q >= 2 && settings.ao !== false) {
      const ao = new GTAOPass(this.scene, this.camera, innerWidth, innerHeight);
      ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 2, scale: 1, samples: q >= 3 ? 16 : 10 });
      ao.blendIntensity = 0.85; comp.addPass(ao); this.ao = ao;
      // a soft effect: worked out at half the resolution (a quarter of the pixels) and scaled up, it looks the same
      const aoSize = ao.setSize.bind(ao); ao.setSize = (w, h) => aoSize(Math.max(1, Math.ceil(w / 2)), Math.max(1, Math.ceil(h / 2)));
      // the AO pass draws the scene again for its depth and normals: leave out what it can't visibly shade (the crowd)
      const hid = [], AO_FAR = 45 * 45;
      const walk = (o) => {
        if (!o.visible) return;
        if (o.isPoints || o.isLine || o.userData.noAO || (o.userData.car && o.position.distanceToSquared(this.camera.position) > AO_FAR)) { hid.push(o); o.visible = false; return; }
        const ch = o.children; for (let i = 0; i < ch.length; i++) walk(ch[i]);
      };
      ao.overrideVisibility = () => { hid.length = 0; walk(ao.scene); r.shadowMap.autoUpdate = false; }; // (this frame's shadow map is already drawn)
      ao.restoreVisibility = () => { for (const o of hid) o.visible = true; hid.length = 0; r.shadowMap.autoUpdate = true; };
    }
    if (GFX.mats && GFX.mats.blob) GFX.mats.blob.opacity = this.ao ? 0.65 : 1; // the cars' ground shadows: lighter where the contact-shadow pass darkens under them too
    // bloom works out its glow (from the brightest parts, at half size and below) but doesn't add it onto the picture: the
    // finish pass below adds it while it reads the picture anyway (one full-screen read and write fewer; the separate
    // invalid-pixel guard pass is gone too). Its bright-pass
    // clears any invalid (NaN/inf) pixel first, so one can't be smeared over the screen by the glow
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.26, 0.5, 1.05);
    this.bloom.blendMaterial.visible = false;
    { const hp = this.bloom.materialHighPassFilter; hp.fragmentShader = hp.fragmentShader.replace('vec4 texel = texture2D( tDiffuse, vUv );', 'vec4 texel = texture2D( tDiffuse, vUv ); if ( any( isnan( texel ) ) || any( isinf( texel ) ) ) texel = vec4( 0.0 ); texel.rgb = min( texel.rgb, vec3( 12.0 ) );'); hp.needsUpdate = true; }
    comp.addPass(this.bloom);
    // finish: the glow added, invalid pixels cleared, the film tone curve and the screen's colour space (what OutputPass did)
    const finish = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, tBloom: { value: null }, toneMappingExposure: { value: r.toneMappingExposure } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform sampler2D tDiffuse, tBloom; varying vec2 vUv;
        #include <tonemapping_pars_fragment>
        void main(){ vec3 c = texture2D(tDiffuse, vUv).rgb + texture2D(tBloom, vUv).rgb; c = any(isnan(c)) || any(isinf(c)) ? vec3(0.0) : min(c, vec3(12.0));
          gl_FragColor = sRGBTransferOETF(vec4(ACESFilmicToneMapping(c), 1.0)); }`,
    });
    finish.material.toneMapped = false; // (it applies the curve itself)
    finish.uniforms.tBloom.value = this.bloom.renderTargetsHorizontal[0].texture; // (ShaderPass copies its uniforms: point at the live glow, not a copy)
    comp.addPass(finish);
    const grade = new ShaderPass({
      // broadcast-style grade: speed blur toward the edges, slight fringing, sharpen, S-curve contrast, warm highlights / cool shadows
      uniforms: { tDiffuse: { value: null }, vig: { value: 0.3 }, speed: { value: 0 }, texel: { value: new THREE.Vector2(1 / innerWidth, 1 / innerHeight) }, heatPos: { value: new THREE.Vector2(-1, -1) }, heatR: { value: 0 }, heatT: { value: 0 }, aspect: { value: 1.7 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `uniform sampler2D tDiffuse; uniform float vig, speed, heatR, heatT, aspect; uniform vec2 texel, heatPos; varying vec2 vUv;
        void main(){ vec2 d = vUv - 0.5; float r2 = dot(d, d);
          // heat shimmer above the exhaust: a small wobble of the picture, strongest just above the pipe
          vec2 hv = (vUv - heatPos) * vec2(aspect, 1.0);
          float hm = heatR > 0.0 ? smoothstep(heatR, 0.0, length(hv * vec2(1.0, 0.55))) * step(-heatR * 0.15, hv.y) : 0.0;
          vec2 uv = vUv + hm * vec2(sin(vUv.y * 420.0 + heatT * 31.0), cos(vUv.x * 380.0 + heatT * 23.0)) * vec2(0.0016, 0.0011);
          vec3 c = texture2D(tDiffuse, uv).rgb;
          float blur = speed * smoothstep(0.04, 0.3, r2);
          // speed blur toward the edges: the taps start at a different point for each pixel, so the streak is a smooth
          // smear instead of six stepped copies (no separate colour fringe: sharp red and blue over a blurred green read as
          // purple and green ghosts round trees and boards)
          if (blur > 0.001) { float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); vec3 acc = c; for (int i = 1; i <= 6; i++) acc += texture2D(tDiffuse, vUv - d * blur * 0.009 * (float(i) - j)).rgb; c = acc / 7.; }
          vec3 nb = (texture2D(tDiffuse, vUv + vec2(texel.x, 0.)).rgb + texture2D(tDiffuse, vUv - vec2(texel.x, 0.)).rgb + texture2D(tDiffuse, vUv + vec2(0., texel.y)).rgb + texture2D(tDiffuse, vUv - vec2(0., texel.y)).rgb) * 0.25;
          c += (c - nb) * 0.35 * (1. - blur);
          c = clamp(c, 0., 1.); // (contrast, vibrance and the warm/cool split are in the tone curve now, for every quality level)
          gl_FragColor = vec4(c * (1. - vig * r2 * 2.2), 1.); }`,
    });
    comp.addPass(grade); this.grade = grade;
    this.smaa = null; // edges are smoothed by the multisampled target above
    this.composer = comp;
  },
  // high-resolution pack (site hq/ folder) for PCs on High or Ultra: 2K ground textures, and 1K lighting images that
  // replace the 512 px ones once downloaded; everything keeps working with the bundled versions until then, or offline
  hqOn() { return !IS_TOUCH && settings.quality >= 2 && location.protocol.startsWith('http'); },
  loadHQ() {
    if (this.hqLoaded || !this.hqOn()) return;
    this.hqLoaded = true;
    applyHQTextures(GFX.tex);
    if (this.hdriName) this.hqHDRI(this.hdriName);
  },
  hqHDRI(name) {
    if (!this.hqLoaded || !this.hqOn()) return;
    const C = this.hdriCache[name]; if (!C || C.hq || C.hqLoading) return;
    C.hqLoading = true;
    new RGBELoader().setDataType(THREE.FloatType).load('hq/' + name + '.hdr', (tex) => {
      const d = tex.image.data; for (let i = 0; i < d.length; i++) if (d[i] > 6) d[i] = 6; // same sun-hotspot cap as the bundled ones
      tex.mapping = THREE.EquirectangularReflectionMapping; tex.needsUpdate = true;
      const pm = new THREE.PMREMGenerator(this.renderer), env = pm.fromEquirectangular(tex).texture; pm.dispose(); tex.dispose();
      const old = C.env; C.env = env; C.hq = true;
      if (this.scene.environment === old) this.scene.environment = env;
      old.dispose();
    }, undefined, () => { C.hqLoading = false; C.hq = true; /* not on this host: keep the bundled one */ });
  },
  // High and Ultra: the player's paint reflects the real surroundings (a cube camera riding with the car) and the sun flares the lens
  setupRealism(P) {
    const q = settings.quality;
    if (this.reflect) { this.reflect.rt.dispose(); if (this.reflect.pmrt) this.reflect.pmrt.dispose(); this.reflect.pm.dispose(); this.reflect = null; }
    if (this.flare) { this.flare.parent && this.flare.parent.remove(this.flare); this.flare = null; }
    if (q < 2) return;
    const rt = new THREE.WebGLCubeRenderTarget(q >= 3 ? 160 : 112, { type: THREE.UnsignedByteType, generateMipmaps: false, minFilter: THREE.LinearFilter }); /* 8-bit on purpose: a stray invalid pixel (NaN) from the scene becomes 0 instead of spreading over the whole blurred copy and blacking out the paint. The blurred levels for rough paint come from the PMREM copy */
    const cam = new THREE.CubeCamera(0.5, 800, rt);
    const shared = new Set(Object.values(GFX.mats));
    const mats = [];
    P.mesh.grp.traverse((o) => { if (!o.isMesh) return; for (const m of [].concat(o.material)) if (m && m.clearcoat >= 0.5 && !shared.has(m) && !mats.includes(m)) mats.push(m); });
    // the paint reads a blurred (PMREM) copy of the cube, made here between frames (see realismFrame); until the first
    // copy exists it keeps the sky image's light
    mats.forEach((m) => { m.envMapIntensity = 1.15; });
    // the reflection view skips the thousands of instanced fans, flags, trees and tufts: invisible in a car's paint, but
    // most of the cost; and it renders the four side faces in turn, the sky/ground faces only now and then (steady cost)
    const heavy = []; this.scene.traverse((o) => { if ((o.isInstancedMesh && (o.count > 150 || o.userData.noAO || o.userData.heavy)) || o.isPoints) heavy.push(o); });
    cam.children.forEach((c) => { c.far = 250; c.updateProjectionMatrix(); }); // beyond that, scenery is a speck in the paint
    this.reflect = { rt, cam, n: 0, mats, heavy, order: [0, 4, 1, 5], k: 0, pm: new THREE.PMREMGenerator(this.renderer), pmrt: null };
    // lens flare: a soft glow on the sun plus ghosts along the line through the centre of the frame
    const tex = (stops, size = 128) => { const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'), gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2); stops.forEach(([o, col]) => gr.addColorStop(o, col)); g.fillStyle = gr; g.fillRect(0, 0, size, size); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
    const glow = tex([[0, 'rgba(255,250,235,1)'], [0.12, 'rgba(255,240,210,0.7)'], [0.4, 'rgba(255,220,170,0.12)'], [1, 'rgba(255,220,170,0)']], 256);
    const ring = tex([[0, 'rgba(255,255,255,0)'], [0.75, 'rgba(255,255,255,0)'], [0.86, 'rgba(180,220,255,0.35)'], [1, 'rgba(255,255,255,0)']]);
    const disc = tex([[0, 'rgba(200,230,255,0.35)'], [0.7, 'rgba(200,230,255,0.15)'], [1, 'rgba(200,230,255,0)']]);
    const fl = new Lensflare();
    fl.addElement(new LensflareElement(glow, 420, 0, new THREE.Color(1, 0.97, 0.9)));
    fl.addElement(new LensflareElement(disc, 60, 0.45, new THREE.Color(0.7, 0.85, 1)));
    fl.addElement(new LensflareElement(ring, 120, 0.7, new THREE.Color(0.8, 1, 0.9)));
    fl.addElement(new LensflareElement(disc, 90, 0.95, new THREE.Color(1, 0.8, 0.6)));
    fl.addElement(new LensflareElement(ring, 200, 1.25));
    this.worldRoot.add(fl); this.flare = fl;
  },
  // cockpit view: your own car takes more light from the sky (its reflections and soft fill), so the halo, wheel,
  // gloves and dash read clearly from inside; it stays darker than outside, like an onboard camera. No extra lights,
  // so nothing to recompile and no cost
  cockpitFill(P, on) {
    const m = P && P.mesh; if (!m) return;
    if (!m.fillMats) {
      const shared = new Set(Object.values(GFX.mats || {})); m.fillMats = [];
      m.grp.traverse((o) => { if (!o.isMesh) return; for (const mt of [].concat(o.material)) if (mt && mt.isMeshStandardMaterial && !shared.has(mt) && !m.fillMats.includes(mt)) m.fillMats.push(mt); });
      m.fillMats.forEach((mt) => (mt.userData.env0 = mt.envMapIntensity));
    }
    if (m.fillOn === on) return; m.fillOn = on;
    m.fillMats.forEach((mt) => { mt.envMapIntensity = mt.userData.env0 * (on ? 1.45 : 1); });
  },
  // flag light panels on the marshal posts: yellow (flashing) in a sector with an incident or under the virtual safety
  // car, blue just ahead of you when a leader is about to lap you; dark otherwise. Colours change only when needed
  marshalFrame(race) {
    const M = GFX.marshal; if (!M || !M.mesh.parent || !race || !race.track) return;
    const T = race.track, now = performance.now(), fl = Math.floor(now / 450) % 2, yel = race.yellow || [], vsc = !!race.vsc, blue = race.rc && race.rc.blueT > 0 && race.mode === 'race';
    const pd = ((race.player.dist % T.length) + T.length) % T.length;
    let key = '';
    const cols = M.idx.map((i) => {
      const s = i * T.ds, sec = Math.min(2, Math.floor(s / race.sectorLen));
      if (vsc || yel[sec]) return fl ? 1 : 0;
      if (blue) { const ahead = (s - pd + T.length) % T.length; if (ahead < 450) return fl ? 2 : 0; }
      return 0;
    });
    key = cols.join(''); if (key === M.key) return; M.key = key;
    const c = new THREE.Color(), pal = [0x050505, 0xffc21a, 0x2f7dff];
    cols.forEach((v, k) => M.mesh.setColorAt(k, c.setHex(pal[v])));
    if (M.mesh.instanceColor) M.mesh.instanceColor.needsUpdate = true;
  },
  realismFrame(P, cam) {
    const R = this.reflect;
    // phones and tablets: a face every second frame (a full turn of the cube still takes about a seventh of a second)
    if (R && R.primed && IS_TOUCH && (R.alt = !R.alt)) R.skip = true; else if (R) R.skip = false;
    if (R && P.mesh && !R.skip) {
      // one face of the reflection cube per frame, so the cost is small and the same every frame (no stutter)
      const r = this.renderer, cc = R.cam;
      // side faces in turn; every 8th cycle also the up/down faces (sky and tarmac barely change)
      const cyc = Math.floor(R.n / 4), f = R.n % 4 === 3 && cyc % 8 === 0 && R.k++ % 2 === 0 ? (R.k % 4 < 2 ? 2 : 3) : R.order[R.n % 4]; R.n++;
      if (R.n % 4 === 1) { P.mesh.grp.getWorldPosition(cc.position); cc.position.y += 0.9; cc.updateMatrixWorld(); }
      R.heavy.forEach((o) => { o.userData.rv = o.visible; o.visible = false; });
      // other cars only close by (further away they are a few pixels in the paint, and each is dozens of draws)
      const cars = this.session && this.session.race ? this.session.race.cars : [], hid = [];
      for (const c of cars) if (c !== P && c.mesh && c.mesh.grp.visible && (c.x - P.x) ** 2 + (c.y - P.y) ** 2 > 900) { c.mesh.grp.visible = false; hid.push(c.mesh.grp); }
      if (cc.coordinateSystem !== r.coordinateSystem) { cc.coordinateSystem = r.coordinateSystem; cc.updateCoordinateSystem(); }
      const vis = P.mesh.grp.visible, flareVis = this.flare ? this.flare.visible : false;
      P.mesh.grp.visible = false; if (this.flare) this.flare.visible = false;
      const prev = r.getRenderTarget(), shadows = r.shadowMap.autoUpdate;
      r.shadowMap.autoUpdate = false; // the main view already updated the shadow map this frame
      // (the paint used to read a blurred copy made once, before any face was drawn: a black world, so a dark car). Now all
      // six faces once at the start, then one face a frame, and a fresh blurred copy after every second cycle (below)
      const faces = R.primed ? [f] : [0, 1, 2, 3, 4, 5];
      if (!R.primed) { P.mesh.grp.getWorldPosition(cc.position); cc.position.y += 0.9; cc.updateMatrixWorld(); }
      try { for (const fc of faces) { r.setRenderTarget(R.rt, fc); r.render(this.scene, cc.children[fc]); } }
      finally { r.setRenderTarget(prev); r.shadowMap.autoUpdate = shadows; R.heavy.forEach((o) => { o.visible = o.userData.rv; }); hid.forEach((g) => (g.visible = true)); P.mesh.grp.visible = vis; } if (this.flare) this.flare.visible = flareVis;
      // a fresh blurred copy for the paint every second cycle, made here between draws: three.js would otherwise make it
      // lazily in the middle of drawing (even while drawing into this cube), which corrupts the picture
      if (!R.primed || R.n % 8 === 0) {
        R.pmrt = R.pm.fromCubemap(R.rt.texture, R.pmrt || null); r.setRenderTarget(prev);
        for (const m of R.mats) if (m.envMap !== R.pmrt.texture) { m.envMap = R.pmrt.texture; m.needsUpdate = true; }
      }
      R.primed = true;
    }
    if (this.flare) {
      // no sun to flare in rain, or at night
      this.flare.visible = !this.isNight && this.sky.visible && this.sun.intensity > 1.5;
      this.flare.position.copy(cam.position).addScaledVector(this.sunDir, 900);
    }
  },
  // keep driving smooth: lower the render resolution when frames run slow (and raise it again with headroom);
  // if that is not enough, step the graphics quality down once and say so
  // ---- free camera: drag the view round the car (a finger on a phone, the mouse on a PC), pinch or scroll to zoom.
  // It drifts back behind the car a few seconds after you let go (and stays put while the game is paused).
  setupOrbit() {
    const view = $('#view'), ptrs = new Map();
    const S0 = () => this.session && !Replay.on && !Podium.on ? this.session : null;
    const get = () => { const S = S0(); if (!S) return null; return (S.orbit = S.orbit || { on: false, yaw: 0, pitch: 0.2, dist: 7, last: 0 }); };
    const span = () => { const p = [...ptrs.values()]; return p.length < 2 ? 0 : Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); };
    view.addEventListener('pointerdown', (e) => {
      if (!S0() || (e.pointerType === 'mouse' && (e.button !== 0 || settings.mouseSteer === 'follow'))) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); try { view.setPointerCapture(e.pointerId); } catch (x) { /* fine */ }
      this.orbitSpan = span();
    });
    view.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId), O = get(); if (!p || !O) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size >= 2) { const sp = span(); if (this.orbitSpan && sp) O.dist = clamp(O.dist * (this.orbitSpan / sp), 3.5, 18); this.orbitSpan = sp; }
      else if (Math.abs(dx) + Math.abs(dy) > 0) { O.yaw -= dx * 0.008; O.pitch = clamp(O.pitch + dy * 0.006, 0.03, 1.35); }
      O.on = true; O.last = performance.now();
    });
    const up = (e) => { ptrs.delete(e.pointerId); this.orbitSpan = span(); };
    view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
    view.addEventListener('wheel', (e) => { const O = get(); if (!O) return; e.preventDefault(); O.dist = clamp(O.dist * (e.deltaY > 0 ? 1.1 : 0.9), 3.5, 18); O.on = true; O.last = performance.now(); }, { passive: false });
    this.orbitPtrs = ptrs;
  },
  orbitEase(O, dt) {
    if (!O.on || this.paused || (this.orbitPtrs && this.orbitPtrs.size) || performance.now() - O.last < 2500) return;
    const k = 1 - Math.exp(-dt * 3);
    O.yaw = angleDiff(O.yaw, 0) * (1 - k); // the short way back round
    O.pitch += (0.2 - O.pitch) * k; O.dist += (7 - O.dist) * k;
    if (Math.abs(O.yaw) < 0.02 && Math.abs(O.pitch - 0.2) < 0.02) { O.on = false; O.yaw = 0; }
  },
  // ---- frame pacing ------------------------------------------------------------------------------
  // The monitor's refresh interval, from the shortest steady gaps between animation frames (a 60, 75, 120 or 144 Hz
  // screen all work). Each frame's time step is snapped to whole refreshes, because that is when the picture is
  // really shown: the small jitter in the browser's timestamps then no longer makes motion jolt. Real time is kept
  // exactly by carrying the difference over.
  pacing(now) {
    const F = (this.fp = this.fp || { buf: [], vs: 1000 / 60, cap: 1, k: 0, lastRaf: now, win: [], calmT: 0, probe: 0, back: 10000 });
    const gap = now - F.lastRaf; F.lastRaf = now;
    if (gap > 2 && gap < 60) { F.buf.push(gap); if (F.buf.length > 120) F.buf.shift(); }
    if (F.buf.length >= 30 && (F.k % 30) === 0) { // the cluster of single-refresh gaps, averaged (timestamp jitter cancels out)
      const s = F.buf.slice().sort((a, b) => a - b), s0 = s[Math.floor(s.length * 0.3)], one = s.filter((g) => Math.abs(g - s0) < s0 * 0.35);
      F.vs = one.reduce((a, b) => a + b, 0) / one.length;
    }
    F.k++;
    // half rate only for fast screens (above ~85 Hz), only in a session, and never while paused
    if (F.cap === 2 && (F.k & 1) && this.session && !this.paused) return true;
    return false;
  },
  smoothDt(raw) {
    const F = this.fp; if (!F || raw <= 0 || raw > 200) return raw;
    const step = F.vs, n = Math.max(1, Math.round(raw / step)); let d = raw;
    if (Math.abs(raw - n * step) < step * 0.3) d = n * step;
    F.drift = (F.drift || 0) + raw - d; const corr = clamp(F.drift, -step * 0.5, step * 0.5) * 0.03; d += corr; F.drift -= corr;
    // is the game keeping up with the screen? count frames that took a refresh longer than they should
    if (this.session && !this.paused && !document.hidden) {
      const want = F.cap * step, late = raw > want * 1.45;
      F.win.push(late ? 1 : 0); if (F.win.length > 120) F.win.shift();
      const missRate = F.win.reduce((a, b) => a + b, 0) / F.win.length, fast = step < 11.8;
      if (F.cap === 1 && fast && F.win.length >= 90 && missRate > 0.2) { F.cap = 2; F.win = []; F.calmT = 0; }
      else if (F.cap === 2) {
        F.calmT += raw; // after a calm spell, try every refresh again; if it still can't keep up, wait longer next time
        if (F.calmT > F.back && missRate < 0.03) { F.cap = 1; F.win = []; F.probe = performance.now(); F.back = Math.min(60000, F.back * 2); }
      }
      if (F.cap === 1 && F.probe && performance.now() - F.probe > 6000) { F.probe = 0; F.back = 10000; } // the probe held: back to normal
    }
    return d;
  },
  // running slowly: once per graphics chip and preset, a card that says why and offers a lighter preset (the player
  // chooses: graphics are never lowered by themselves)
  slowCard(fps) {
    const key = 'slowCard.' + (this.gpuName || '?') + '.' + (settings.preset || settings.quality); if (store.get(key, false)) { Hud.flash('Running slow: try the Smooth or Lite preset in Settings → Graphics & sound'); return; }
    store.set(key, true);
    const el = $('#slow-card'), why = this.remoteGPU ? 'You are playing through Remote Desktop, which gives the game no graphics card. Play on the computer itself, or use a game-streaming app such as Parsec or Moonlight.'
      : this.softGPU ? 'Your browser is not using the graphics card, so the 3D is drawn on the processor (about ten times slower). In Chrome or Edge: Settings → System → turn on "Use graphics acceleration when available", then restart the browser.'
      : this.weakGPU ? 'Your computer uses graphics built into the processor. The Lite preset is made for it: about 720p scaled to your screen, no screen effects, and it keeps the frame rate up.'
      : 'Your graphics card is struggling with this preset. Smooth keeps the look with fewer effects; Lite is lighter still.';
    const nf = Math.max(1, Math.round(fps)); el.innerHTML = `<b>Running at about ${nf} frame${nf === 1 ? '' : 's'} a second</b><p>Graphics in use: ${this.gpuName || 'unknown'}.</p><p>${why}</p><div class="actions"><button type="button" class="btn primary" data-p="${this.weakGPU || this.softGPU || this.remoteGPU ? 'lite' : 'smooth'}">Switch to ${this.weakGPU || this.softGPU || this.remoteGPU ? 'Lite' : 'Smooth'}</button><button type="button" class="btn" data-p="">Keep these graphics</button></div>`;
    el.hidden = false;
    el.querySelectorAll('button').forEach((b) => (b.onclick = () => { el.hidden = true; if (b.dataset.p) { Menu.applyPreset(b.dataset.p); Menu.sync(); Hud.flash(b.dataset.p === 'lite' ? 'Lite preset on' : 'Smooth preset on'); } }));
    clearTimeout(this.slowT); this.slowT = setTimeout(() => (el.hidden = true), 20000);
  },
  perf(dt) {
    const S = this.session; if (!S || this.paused || document.hidden) { this.pf = null; return; }
    const now = performance.now(), pf = (this.pf = this.pf || { t0: now + 2000, n: 0, slow: 0 }); // the first 2 s of a session don't count
    if (now < pf.t0) return;
    pf.n++; if (now - pf.t0 < 1500) return;
    const fps = (pf.n * 1000) / (now - pf.t0); pf.t0 = now; pf.n = 0;
    if (!settings.autoRes) {
      // full resolution: just point out the option once if it really struggles (or the real cause: no graphics card in use)
      pf.slow = fps < 30 ? pf.slow + 1 : 0;
      if (pf.slow >= 4 && !this.slowHint) { this.slowHint = true; this.slowCard(fps); }
      return;
    }
    const sc = this.resScale || 1;
    const floor = this.weakGPU ? 0.6 : 0.75; // a built-in graphics chip may go a little softer to stay smooth
    if (fps < 50 && sc > floor) { this.resScale = Math.max(floor, sc - 0.05); this.resize(); }
    else if (fps > 58 && sc < 1) { this.resScale = Math.min(1, sc + 0.05); this.resize(); }
  },
  resize() {
    const w = innerWidth, h = innerHeight;
    const dpr = devicePixelRatio || 1;
    let pr = Math.min(dpr, [1, 1, 1.5, 2][settings.quality]);
    // a pixel budget per quality level, so a big or high-DPI monitor doesn't multiply the work: about 1080p on Medium,
    // 1440p on High and 4K on Ultra, drawn at that size and scaled to fill the screen (normal screens are unaffected)
    const budget = [0.95e6, 2.1e6, 3.7e6, 8.3e6][settings.quality] || 3.7e6; // Low draws about 720p and scales it up
    if (w * h * pr * pr > budget) pr = Math.sqrt(budget / (w * h));
    pr *= settings.autoRes ? this.resScale || 1 : 1;
    this.renderPx = Math.round(w * pr) + '×' + Math.round(h * pr);
    this.renderer.setPixelRatio(pr); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.composer) { this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
    if (this.grade) this.grade.uniforms.texel.value.set(1 / (w * pr), 1 / (h * pr));
  },
  render(cam) {
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, cam || this.camera);
  },
  // shaders compiled ahead of time (while loading) must be the versions the scene is really drawn with. With the effects
  // chain on, the scene is drawn into its own picture (linear colour, the tone curve comes later), and those are different
  // shaders from the ones for drawing straight to the screen. Compiled for the screen, every material was compiled a
  // second time the first time it showed up: the wheel blur discs at the start, sparks, the rain... each a stutter
  intoScenePicture(fn) {
    const r = this.renderer, prev = r.getRenderTarget();
    try { r.setRenderTarget(this.composer ? this.composer.renderTarget1 : null); fn(); } catch (e) { /* older drivers: compiled on first sight instead */ } finally { r.setRenderTarget(prev); }
  },
  // every shader the session can need, compiled now behind the loading screen rather than the first time something shows
  // up (the start, the first crash, the safety car, rain, the pit crew), when each one is a visible stutter on a phone.
  // What is hidden is shown, wherever it is, for one draw of the whole picture (that also builds its shadow and
  // contact-shadow versions, which a plain compile doesn't), then hidden again
  warmShaders() {
    const shown = [], unculled = [], sm = this.renderer.shadowMap, S = this.session;
    // first the things the first frames would change: the rain streaks exist, and your paint has its reflection (a
    // different shader from the sky's light it starts with)
    if (S) try { this.weatherVisuals(0, S.race); this.realismFrame(S.race.player, this.camera); } catch (e) { /* the frames do it */ }
    this.scene.traverse((o) => { if (!o.visible) { o.visible = true; shown.push(o); } });
    for (const o of shown) o.traverse((q) => { if (q.frustumCulled) { q.frustumCulled = false; unculled.push(q); } });
    try { this.intoScenePicture(() => this.renderer.compile(this.scene, this.camera)); sm.needsUpdate = true; this.render(); }
    catch (e) { /* compiled on first sight instead */ }
    finally { for (const o of unculled) o.frustumCulled = true; for (const o of shown) o.visible = false; sm.needsUpdate = true; }
  },
  getTrack(id) {
    if (!this.trackCache[id]) this.trackCache[id] = buildTrack(TRACKS.find((t) => t.id === id));
    return this.trackCache[id];
  },
  clearWorld() {
    if (!this.worldRoot) return;
    this.scene.remove(this.worldRoot);
    // everything the session made, the parts detached from distant cars included (see disposeTree)
    disposeTree(this.worldRoot);
    for (const r of DETACHED) disposeTree(r); DETACHED.clear(); SHADOW_SWAP.clear();
    this.worldRoot = null;
  },
  buildScene(T, todOverride) {
    this.clearWorld();
    const root = new THREE.Group(); this.worldRoot = root;
    // time of day: the circuit's own, or day / sunset / night on any circuit (the theme is swapped for this build only)
    const theme = T.spec.theme, base = THEMES[theme], tod = todOverride || settings.tod || 'auto';
    const th = tod === 'night' ? { ...base, sky: THEMES.desert.sky, sunColor: THEMES.desert.sunColor, time: 'night' }
      : tod === 'sunset' ? { ...base, sky: ['#3d4f78', '#f5a463'], sunColor: '#ff9e52', time: 'sunset' }
      : tod === 'overcast' ? { ...base, sky: THEMES.airfield.sky, sunColor: THEMES.airfield.sunColor, time: 'overcast' }
      // default ('Circuit default' or 'Day'): sunny with a few clouds; only the floodlit night race keeps its night
      : (tod === 'day' && base.time === 'night') || base.time === 'overcast' ? { ...base, sky: THEMES.parkland.sky, sunColor: THEMES.parkland.sunColor, time: 'day' } : base;
    THEMES[theme] = th; try {
    const night = th.time === 'night';
    const hdriName = night ? 'night' : { parkland: 'sky', airfield: 'sky', forest: 'forest', street: 'city', tropical: 'sky', island: 'bridge', desert: 'sky', prairie: 'sky' }[theme]; // (prairie had the dawn sky light: purple tarmac under a midday sky)
    if (!this.hdriCache[hdriName]) {
      const h = loadHDRI(hdriName), pm = new THREE.PMREMGenerator(this.renderer);
      this.hdriCache[hdriName] = { env: pm.fromEquirectangular(h.tex).texture, sunDir: h.sunDir }; h.tex.dispose(); pm.dispose();
    }
    const H = this.hdriCache[hdriName];
    this.hdriName = hdriName; this.hqHDRI(hdriName);
    // keep the HDRI's sun but never let it sit too low for readable shadows
    const sunDir = night ? new THREE.Vector3(0.15, 1, 0.2).normalize() : H.sunDir.clone();
    // a low, golden sun at sunset; otherwise high enough for readable shadows
    if (th.time === 'sunset') { sunDir.y = 0; sunDir.normalize().multiplyScalar(0.97); sunDir.y = 0.2; sunDir.normalize(); }
    else if (!night && sunDir.y < 0.35) { sunDir.y = 0.35; sunDir.normalize(); }
    this.sunDir = sunDir; this.isNight = night;
    this.scene.environment = H.env;
    this.wx = null; // weather baselines belong to this scene's lights
    const sky = buildSky(theme, sunDir); root.add(sky); this.sky = sky;
    const { world, lightMats, wetMats } = buildWorld(T, theme, settings.quality); root.add(world); this.lightMats = lightMats; this.wetMats = wetMats;
    const dusk = th.time === 'sunset';
    // distance haze: a light sky blue on clear days (it used to lean grey), grey only when it is overcast
    const fogCol = night ? new THREE.Color('#1a1828') : dusk ? new THREE.Color('#e7b48c') : th.time === 'overcast' ? new THREE.Color(th.sky[1]).lerp(new THREE.Color('#c9d6e3'), 0.4) : new THREE.Color('#b8d2ec');
    this.scene.fog = new THREE.FogExp2(fogCol, night ? 0.00035 : 0.00011);
    this.scene.background = fogCol;
    const hemi = (this.hemi = new THREE.HemisphereLight(night ? 0x9fb0d8 : dusk ? 0xffb27a : 0xdfe9f5, night ? 0x3a3024 : dusk ? 0x3a2418 : 0x5a5040, night ? 1.4 : dusk ? 0.6 : 0.35)); root.add(hemi);
    const sun = new THREE.DirectionalLight(night ? 0xfff1dd : th.sunColor, night ? 2.2 : th.time === 'overcast' ? 2.2 : th.time === 'sunset' ? 2.8 : 3.4);
    const q = settings.quality;
    sun.castShadow = true; // phones too: without shadows the cars and scenery look pasted on
    sun.shadow.mapSize.set(...[[1024, 1024], [1024, 1024], [2048, 2048], [4096, 4096]][q]);
    this.renderer.shadowMap.type = q <= 1 || (IS_TOUCH && q <= 2) ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap; // Low and Medium (and High on phones and tablets): one shadow lookup instead of a soft filter for every lit pixel
    const ext = q === 0 ? 38 : q === 3 ? 48 : 60, sc = sun.shadow.camera; sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 1; sc.far = 600;
    sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.03; sun.shadow.radius = 3;
    this.shadowCell = ((2 * ext) / sun.shadow.mapSize.x) * 0.9; // the car parts' shadow stand-ins weld corners finer than this (see shadowGeo)
    root.add(sun); root.add(sun.target); this.sun = sun;
    this.scene.add(root);
    Hud.buildMap(T);
    } finally { THEMES[theme] = base; }
  },
  // studio portrait of a team's car, drawn with the main renderer into a corner of the canvas and copied out
  carThumb(team) {
    const W = 360, H = 150, r = this.renderer;
    if (!r || !GFX.geo || !this.scene) return '';
    const pr = r.getPixelRatio();
    if (!this.thumbScene) {
      const sc = new THREE.Scene(); sc.background = new THREE.Color('#161a20');
      const key = new THREE.DirectionalLight(0xffffff, 2.6); key.position.set(3, 6, 4); sc.add(key, new THREE.HemisphereLight(0xdfe8ff, 0x2a2c30, 0.8));
      const floor = new THREE.Mesh(new THREE.CircleGeometry(5, 48).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.6 })); sc.add(floor);
      const cam = new THREE.PerspectiveCamera(24, W / H, 0.1, 50); cam.position.set(3.1, 1.5, 6.5); cam.lookAt(0.1, 0.32, 0);
      this.thumbScene = sc; this.thumbCam = cam;
    }
    const sc = this.thumbScene; sc.environment = this.scene.environment;
    const dr = team.drivers.find((d) => d.code === settings.driver) || team.drivers[0];
    const car = makeCar(team, dr.num, GFX.geo, GFX.mats, 'M'); sc.add(car.grp);
    const ph = r.domElement.height;
    r.setScissorTest(true); r.setScissor(0, 0, W, H); r.setViewport(0, 0, W, H);
    r.render(sc, this.thumbCam);
    const c = document.createElement('canvas'); c.width = W * pr; c.height = H * pr;
    c.getContext('2d').drawImage(r.domElement, 0, ph - H * pr, W * pr, H * pr, 0, 0, W * pr, H * pr);
    r.setScissorTest(false); r.setViewport(0, 0, r.domElement.width / pr, r.domElement.height / pr);
    sc.remove(car.grp);
    if (!this.session) this.render(); // the portrait was drawn into the corner of the screen: the menu goes straight back over it
    const shared = new Set(Object.values(GFX.mats));
    car.grp.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach((m) => { if (!shared.has(m)) { if (m.map && !m.map.userData.keep && !Object.values(GFX.tex).includes(m.map)) m.map.dispose(); m.dispose(); } }); });
    return c.toDataURL('image/jpeg', 0.86);
  },
  preview(trackId) {
    if (this.session) return;
    const T = this.getTrack(trackId);
    this.buildScene(T);
    if (this.previewCar) this.worldRoot.remove(this.previewCar.grp);
    // in career the showroom shows your career car
    const car = settings.mode === 'career' && Career.data;
    const team = car ? Career.team() : TEAMS.find((t) => t.id === settings.team), dr = team.drivers.find((d) => d.code === settings.driver) || team.drivers[0];
    this.previewCar = makeCar(team, car ? Career.data.num : dr.num, GFX.geo, GFX.mats, 'M', false, car ? Career.livery() : null);
    if (car) addUpgradeParts(this.previewCar, Career.data.rd, team);
    this.worldRoot.add(this.previewCar.grp);
    // showroom spot: on the start/finish line, with the main grandstand across the track behind it
    const st = GFX.mainStand, off = st ? ((st.mid > T.n / 2 ? st.mid - T.n : st.mid) * T.ds) : 0;
    const i = (Math.round((st && Math.abs(off) > st.L * 0.35 ? off : -3) / T.ds) + T.n) % T.n;
    poseOnRoad(this.previewCar.grp, T, T.px[i], T.py[i], Math.atan2(T.ty[i], T.tx[i]), i);
    this.previewSpot = i;
    // no fireworks in the menu: the showroom camera looks away from the grandstand they burst over
    if (this.fireworks) this.fireworks.dispose(); this.fireworks = null;
    this.previewT = 0; this.previewTrack = T; this.previewYaw = this.previewCar.grp.rotation.y; this.previewSpin = this.previewSpin || 0;
    this.teamAccent(team);
  },
  // menu accent follows the team: its brightest livery colour, readable on the dark UI
  teamAccent(team) {
    const lum = (h) => { const n = parseInt(h.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    const sat = (h) => { const n = parseInt(h.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255]; return Math.max(...c) - Math.min(...c); };
    // the team's main colour, lifted toward white until it reads on the near-black UI; greys and whites fall through to the next colour
    const lift = (h) => {
      const c = new THREE.Color(h), hsl = {}; c.getHSL(hsl);
      for (let k = 0; k < 20 && lum('#' + c.getHexString()) < 0.16; k++) c.setHSL(hsl.h, Math.max(hsl.s, 0.75), (hsl.l = Math.min(0.62, hsl.l + 0.03)));
      return '#' + c.getHexString();
    };
    const base = [team.c1, team.c2, team.c3, team.tip].filter(Boolean).find((h) => sat(h) > 60);
    const pick = base ? lift(base) : '#ffd21f';
    const m = $('#menu'); m.style.setProperty('--accent', pick); m.style.setProperty('--accent-ink', lum(pick) > 0.35 ? '#111' : '#fff');
  },
  // online race from the host's start message
  startOnline(m) {
    if (this.session) this.quit();
    Net.racing = true;
    const human = (p, i) => {
      const team = TEAMS.find((t) => t.id === p.team) || TEAMS[0], base = team.drivers.find((d) => d.num === p.num) || team.drivers[0];
      return { team, driver: { name: p.name, code: 'N' + i, abbr: p.name.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'PLY', num: base.num, skill: 1 } };
    };
    const all = m.players.map((p, i) => Object.assign({ key: p.key }, human(p, i)));
    const me = all.find((p) => p.key === Net.me) || all[0];
    this.start({ online: true, mode: 'race', track: m.track, laps: m.laps, weather: m.weather, team: me.team, driver: me.driver, opponents: 0,
      remotes: all.filter((p) => p !== me), gridOrder: m.grid.map((k) => all.find((p) => p.key === k).driver.code),
      lightsOutAt: m.lightsOutAt, seed: m.seed, tod: m.tod, ref: Date.now() - (Net.host ? 0 : 150) });
  },
  // cfg (career) overrides the free-play settings
  start(cfg) {
    cfg = cfg || null; this.cfg = cfg;
    this.audio.start(); this.audio.setVolume(settings.volume);

    const mode = cfg ? cfg.mode : settings.mode;
    const T = this.getTrack(cfg ? cfg.track : settings.track);
    $('#loading').innerHTML = '<span>Building circuit…</span>' + (cfg && cfg.career && !cfg.sprint ? CareerGoals.briefHTML() : ''); // the weekend's objectives while it loads
    $('#loading').hidden = false; $('#menu').hidden = true; document.activeElement?.blur?.(); // menu focus must not hold on to keys in the car
    setTimeout(() => {
      this.buildScene(T, cfg && cfg.tod);
      this.previewCar = null; this.fireworks = null; this.fwReady = null;
      const team = cfg ? cfg.team : TEAMS.find((t) => t.id === settings.team), driver = cfg ? cfg.driver : team.drivers.find((d) => d.code === settings.driver) || team.drivers[0];
      const opp = mode === 'trial' ? 0 : mode === 'practice' ? (cfg && cfg.wkSession ? cfg.opponents : settings.traffic) : cfg ? cfg.opponents : settings.opponents;
      const gridSlot = { pole: 0, mid: Math.floor(opp / 2), back: opp, random: Math.floor(Math.random() * (opp + 1)) }[settings.grid];
      const race = new Race(T, {
        mode, weather: cfg ? cfg.weather || 'dry' : settings.weather, laps: cfg ? cfg.laps : settings.laps, opponents: opp, team, driver, gridSlot, aiPace: settings.aiPace, compound: settings.compound,
        replaceCode: cfg && cfg.replaceCode, upgrades: cfg && cfg.upgrades, gridOrder: cfg && cfg.gridOrder, quali: cfg && cfg.quali,
        remotes: cfg && cfg.remotes, lightsOutAt: cfg && cfg.lightsOutAt, seed: cfg && cfg.seed, damage: settings.damage, formation: cfg && cfg.pitStart ? 'off' : settings.formation, // (a pit lane start waits in the pits)
        rival: cfg && cfg.career && Career.data ? Career.data.rival : null,
        assist: { tc: settings.tc, abs: settings.abs, autoGear: settings.autoGear, stab: settings.stab, brakeAssist: !!settings.brakeAssist },
      });
      if (cfg && cfg.online) race.lightsT = -(4 - (Date.now() - cfg.ref) / 1000); // lights start 4 s after the host pressed start, for everyone
      this.session = { T, race, acc: 0, meshes: [], camMode: settings.camera, camSmooth: null, finishedAt: 0, ghost: null, ghostRec: [], ghostT: 0, msgs: [], shake: 0, online: !!(cfg && cfg.online), netT: 0 };
      race.cars.forEach((c) => {
        const m = makeCar(c.team, c.driver.num, GFX.geo, GFX.mats, c.compound, c === race.player, c === race.player && cfg ? cfg.livery : null);
        this.worldRoot.add(m.grp); this.session.meshes.push(m); c.mesh = m; m.grp.userData.car = true; carDetailLOD(m); if (m.detail && c !== race.player) addFarCar(m);
      });
      PitCrew.reset(this.worldRoot);
      if (race.mode === 'race' || race.mode === 'practice') this.intoScenePicture(() => PitCrew.prewarm(race.player.team, this.renderer, this.camera, this.scene));
      this.gridMark(race.phase === 'formation');
      this.setupCockpit(race.player);
      this.setupRealism(race.player);
      if (mode === 'trial' && !(cfg && cfg.quali)) this.setupGhost(T, team);
      $('#p-finishq').hidden = !(cfg && (cfg.quali || cfg.wkSession === 'P')); $('#p-finishq').textContent = cfg && cfg.wkSession ? 'End session' : 'Finish qualifying';
      Weekend.startNote(race);
      this.buildRacingLine(T);
      this.pf = null; this.resScale = this.resScale || 1;
      store.set('running', { at: Date.now(), q: settings.quality, track: T.spec.id, mode });
      Replay.reset(race); applySetup(race.player); Radio.reset(); this.sc = null; this.debris = null; this.fparts = null;
      // made now (hidden), not at the first crash or the first safety car: their shaders are compiled below, during loading,
      // instead of freezing the screen at exactly the moment something happens
      this.ensureDebris(); if (race.mode === 'race' && !race.quali) { this.scMesh(true); this.scMesh(false); }
      this.fwReady = race.mode === 'race' ? new Fireworks(this.worldRoot, T, GFX.mainStand) : null; if (this.fwReady) this.fwReady.pts.visible = false; // (the chequered flag's: lit when you finish)
      if (cfg && cfg.career && cfg.upgrades) addUpgradeParts(race.player.mesh, cfg.upgrades, race.player.team);
      this.skids = new Skids(this.worldRoot); this.previewSpot = undefined;
      if (settings.quality === 0) liteMaterials(this.worldRoot);
      this.warmShaders();
      if (cfg && cfg.online) race.lightsT = -(4 - (Date.now() - cfg.ref) / 1000); // (again, now loading is done: the lights stay in step with everyone's however long it took)
      Hud.show(race); MouseWheel.show(!this.touchOn); $('#loading').hidden = true; $('#perf').hidden = !settings.showPerf; this.pm = null;
      this.setupTouch(true);
      this.paused = false; document.body.classList.remove('is-paused');
      this.resize();
    }, 30);
  },
  // rain: darker sky and denser fog, falling drops around the camera, a wet and reflective track
  weatherVisuals(dt, race) {
    const E = race.env, rain = E.rain, wet = E.wet, W = (this.wx = this.wx || {});
    if (W.sun === undefined) { W.sun = this.sun.intensity; W.fog = this.scene.fog.density; W.fogCol = this.scene.fog.color.clone(); W.hemi = this.hemi.intensity; }
    const k = Math.min(1, rain * 1.3);
    this.sun.intensity = W.sun * (1 - 0.7 * k); this.hemi.intensity = W.hemi * (1 + 0.8 * k);
    this.scene.fog.density = W.fog * (1 + 5 * k); this.scene.fog.color.copy(W.fogCol).lerp(new THREE.Color('#7d848c'), k);
    this.scene.background = this.scene.fog.color; this.sky.visible = k < 0.35;
    for (const m of this.wetMats || []) { m.roughness = 1 - 0.5 * wet; m.color.setScalar(1 - 0.55 * wet); m.envMapIntensity = 1 + 0.5 * wet; }
    if (!this.rainFx) {
      const N = settings.quality >= 2 ? 4000 : settings.quality === 1 ? 2400 : 1200, pos = new Float32Array(N * 6), g = new THREE.BufferGeometry();
      for (let i = 0; i < N; i++) { const x = (Math.random() - 0.5) * 60, y = Math.random() * 30, z = (Math.random() - 0.5) * 60; pos.set([x, y, z, x, y - 0.6, z], i * 6); }
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xc8d2dc, transparent: true, opacity: 0.45, depthWrite: false }));
      lines.frustumCulled = false; this.scene.add(lines); this.rainFx = { lines, pos, N };
    }
    const R = this.rainFx; R.lines.visible = rain > 0.03;
    if (R.lines.visible) {
      const c = this.camera.position, p = R.pos, fall = 24 * dt;
      for (let i = 0; i < R.N; i++) {
        let o = i * 6, y = p[o + 1] - fall;
        if (y < -2) y += 30;
        p[o + 1] = y; p[o + 4] = y - 0.6;
      }
      R.lines.position.set(c.x, c.y - 12, c.z); R.lines.geometry.attributes.position.needsUpdate = true;
      R.lines.geometry.setDrawRange(0, Math.floor(R.N * Math.min(1, rain)) * 2);
    }
  },
  setupCockpit(car) {
    // the player's car swaps the simple wheel for the detailed one with a live display
    const m = car.mesh;
    if (m.sw) { m.swSpin.remove(m.sw.g); disposeTree(m.sw.g); } // replace the lightweight wheel with the full one (live display); the old one is freed
    const sw = makeSteeringWheel(car.team); m.sw = sw;
    m.swSimple.forEach((o) => (o.visible = false));
    m.swSpin.add(sw.g);
    // one draw per look instead of one per part (the shift lights, the flag lights and the rotaries stay their own)
    mergeByLook(sw.g, { skipMats: [...sw.leds, ...sw.flags], skipObjs: sw.rotaries, keep: sw.wrists });
    // forearms run to the wrists of the detailed gloves
    m.arms.forEach((a, i) => { a.hand = sw.wrists[i]; a.hand.userData.wrist = true; });
    if (m.avatar && m.avatar.hands) m.avatar.hands.visible = false;
    this.session.wheel = { tilt: m.swTilt, spin: m.swSpin, canvas: sw.canvas, tex: sw.tex, ctx: sw.canvas.getContext('2d'), t: 0, leds: sw.leds, flags: sw.flags, rotaries: sw.rotaries };
    this.setupMirrors(car);
  },
  setupGhost(T, team) {
    const best0 = store.get('tt.' + T.spec.id, null), best = best0 && (best0.layout || 1) === T.layout ? best0 : null; // a lap from before the hills is not a fair target
    const m = makeCar(team, 0, GFX.geo, GFX.mats);
    m.grp.traverse((o) => { if (o.material) { o.material = (Array.isArray(o.material) ? o.material : [o.material]).map((mm) => { const c = mm.clone(); c.transparent = true; c.opacity = 0.28; c.depthWrite = false; return c; }); if (o.material.length === 1) o.material = o.material[0]; o.castShadow = false; } });
    m.grp.visible = false; this.worldRoot.add(m.grp);
    this.session.ghost = { mesh: m, data: best ? best.ghost : null, best: best ? best.time : Infinity };
  },
  buildRacingLine(T) {
    if (settings.line === 'off') return;
    const pos = [], col = [], idx = [];
    const add = (i) => {
      const o = T.lineO[i], x = T.px[i] + T.nx[i] * o, y = T.py[i] + T.ny[i] * o;
      const brake = T.lineV[i] < T.lineVf[i] - 0.8, coast = !brake && T.lineV[i] < 94 && T.lineV[(i + 6) % T.n] < T.lineV[i] + 0.3;
      const c = brake ? [1, 0.12, 0.1] : coast ? [1, 0.75, 0.1] : [0.15, 0.9, 0.35];
      const show = settings.line === 'full' || brake || coast;
      for (const s of [-0.35, 0.35]) { pos.push(x + T.nx[i] * s, roadZ(T, i, o + s) + 0.03, -(y + T.ny[i] * s)); col.push(...c); } // on the road surface (hills, banking, camber)
      return show;
    };
    let prevShow = false;
    for (let k = 0; k <= T.n; k++) {
      const show = add(k % T.n), b = k * 2;
      if (k > 0 && show && prevShow) idx.push(b - 2, b, b - 1, b - 1, b, b + 1);
      prevShow = show;
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    this.worldRoot.add(m);
  },
  quit() {
    if (Replay.tvOn) Replay.setTV(false);
    delete $('#results').dataset.wk;
    FFB.release(); // the wheel gets its own centring back
    MouseWheel.show(false);
    store.set('running', null);
    if (this.session && this.session.mirror) { this.session.mirror.sides.forEach((sd) => sd.rt.dispose()); this.session.mirror = null; } // free the mirror pictures
    document.body.classList.remove('starting', 'formation', 'is-paused'); $('#formbar').hidden = true;
    Radio.reset();
    if (Replay.on) { Replay.on = false; $('#replay').hidden = true; document.body.classList.remove('replaying'); }
    $('#perf').hidden = true;
    if (this.reflect) { this.reflect.rt.dispose(); if (this.reflect.pmrt) this.reflect.pmrt.dispose(); this.reflect.pm.dispose(); this.reflect = null; } this.flare = null;
    document.body.classList.remove('race-settings'); delete $('#menu').dataset.drawer;
    if (this.session && this.session.online) { Net.racing = false; }
    if (this.wx && this.session) this.weatherVisuals(0, { env: { rain: 0, wet: 0 } }); if (this.rainFx) this.rainFx.lines.visible = false;
    this.session = null; this.paused = false; this.audio.silence();
    Hud.hide(); $('#touch').hidden = true; document.body.classList.remove('touch', 'pad-drive'); this.padDrive = false; $('#rotate').hidden = true; $('#pause').hidden = true; $('#results').hidden = true; $('#menu').hidden = false;
    $('#r-again').textContent = 'Race again'; $('#r-menu').textContent = 'Main menu'; $('#r-menu').hidden = false;
    $('#res-head').innerHTML = '<tr><th>Pos</th><th>Driver</th><th>Team</th><th>Time</th><th>Best lap</th><th>Pen.</th><th>Grid</th></tr>';
    const wasCareer = this.cfg && this.cfg.career; this.cfg = null;
    if (wasCareer) Career.render();
    this.preview(wasCareer && Career.data && Career.track() ? Career.track().id : settings.track);
  },
  restart() { Menu.raceSettings(false); $('#pause').hidden = true; $('#results').hidden = true; this.session = null; this.start(this.cfg); },
  togglePause(force) {
    if (!this.session) return;
    this.paused = force !== undefined ? force : !this.paused;
    $('#pause').hidden = !this.paused;
    $('#pc-btns').hidden = this.paused; document.body.classList.toggle('is-paused', this.paused);
    $('#p-restart').hidden = !!this.session.online; // an online race restarts for everyone or no one
    $('#p-pad').innerHTML = Pads.summary(); $('#p-pad').hidden = !$('#p-pad').innerHTML;
    { const t = this.session.race.strategyText(this.session.race.player); $('#p-strat').textContent = t; $('#p-strat').hidden = !t; }
    // Watch on TV: offline races only, and in a career only once you are out of it (the AI must not race, or qualify, for you)
    { const r = this.session.race, P = r.player, career = this.cfg && this.cfg.career; $('#p-tv').hidden = r.mode !== 'race' || r.quali || this.session.online || (career && !P.dnf && !P.finished); $('#p-tv').textContent = Replay.tvOn ? 'Back to driving' : 'Watch on TV'; }
    { const P = this.session.race.player, log = P.lapLog || [], el = $('#p-laps');
      el.hidden = !(this.paused && this.session.race.mode !== 'race' && log.length);
      if (!el.hidden) {
        const best = Math.min(...log.filter((l) => l.valid).map((l) => l.t));
        el.innerHTML = `<b>This session · ${log.length} lap${log.length === 1 ? '' : 's'}${isFinite(best) ? ` · best ${fmtTime(best)}` : ''}</b><ol>${log.map((l, i) => `<li class="${l.valid ? (l.t === best ? 'best' : '') : 'del'}"><span>Lap ${i + 1}</span><span>${fmtTime(l.t)}</span><span>${l.valid ? (l.t === best ? 'Best' : isFinite(best) ? '+' + (l.t - best).toFixed(3) : '') : 'Deleted'}</span></li>`).join('')}</ol>`;
        el.querySelector('ol').scrollTop = 1e6;
      } }
    $('#p-garage').hidden = this.session.race.mode !== 'practice' || !!this.session.race.player.pit;
    $('#p-skipform').hidden = this.session.race.phase !== 'formation';
    { const el = $('#p-obj'), c = this.cfg, R = this.session.race, on = this.paused && c && c.career;
      el.innerHTML = on ? (!c.sprint ? CareerGoals.briefHTML() : '') + (R.mode === 'race' && R.phase !== 'grid' && R.phase !== 'formation' ? Champ.liveHTML(R, !!c.sprint) : '') : ''; el.hidden = !el.innerHTML; }
    if (!this.paused) Menu.raceSettings(false);
    if (this.paused) this.audio.silence();
  },

  frame(now) {
    requestAnimationFrame((t) => this.frame(t));
    this.inFrame = true; this.posed = false;
    try { this.frameBody(now); } finally { this.inFrame = false; }
  },
  frameBody(now) {
    if (this.pacing(now)) return; // a fast monitor the game can't keep up with: draw on every other refresh, evenly
    const raw = now - this.last; this.last = now;
    const dt = Math.min(0.1, this.smoothDt(raw) / 1000); // stays real time down to 10 fps instead of turning into slow motion
    this.perf(dt); this.meter(raw);
    this.input.tickCapture();
    const S = this.session;
    if (this.sky && this.sky.userData.clouds) this.sky.userData.clouds.uniforms.t.value += dt;
    if (GFX.wind) GFX.wind.value += dt;
    if (!S) { Crowd.update(dt, null); this.menuFrame(dt); this.render(); return; }
    const race = S.race, P = race.player;
    const portrait = this.touchOn && innerHeight > innerWidth;
    $('#rotate').hidden = !portrait;
    if (Podium.on || Replay.on) FFB.idle(); // the wheel lets go (these paths return before the race's own update)
    if (Podium.on) { // after the flag: parc fermé and the podium (the ceremony drives the camera)
      this.input.poll(dt, P.vx, settings);
      try { Podium.frame(dt); } catch (err) { reportError(err); Podium.end(); }
      return;
    }
    if (Replay.on) { // replay: the live race stays frozen underneath
      this.input.poll(dt, P.vx, settings);
      Replay.frame(dt); this.updateVisuals(dt, S, {}); Replay.camera(this.camera); this.render(); Hud.update(dt, S, {});
      return;
    }
    const inp = this.input.poll(dt, P.vx, settings);
    // a controller driving a phone: the on-screen controls step aside (a touch anywhere brings them back)
    { const pd = this.touchOn && padOn0(this.input); if (pd !== this.padDrive) { this.padDrive = pd; document.body.classList.toggle('pad-drive', pd); } }
    if (inp.pausePressed && $('#results').hidden) this.togglePause();
    if (S.online && this.paused) { const h = 1 / 360; S.acc += dt; let k = 0; while (S.acc >= h && k < 40) { race.step(h, { steer: 0, throttle: 0, brake: 1 }); S.acc -= h; k++; } }
    if (this.paused) FFB.idle();
    if (!this.paused) {
      this.applyPlayerControls(inp, P, race);
      if (this.cfg && this.cfg.pitStart && race.mode === 'race' && (race.phase !== 'green' || race.greenT < 4)) { inp.throttle = 0; inp.brake = 1; } // pit lane start: held until the field has gone
      Weekend.tick(S, race);
      const h = 1 / 360; S.acc += dt; let steps = 0;
      while (S.acc >= h && steps < 40) { for (const c of race.cars) { c._px = c.x; c._py = c.y; c._ph = c.h; } race.step(h, Replay.tvOn && S.tvAI ? S.tvAI.control(h, race.cars, race) : inp); S.acc -= h; steps++; } // watching on TV: the AI drives your car
      if (steps >= 40) S.acc = 0;
      this.handleEvents(race);
      if (Replay.on || Replay.tvOn || !$('#results').hidden) FFB.idle(); else FFB.update(dt, P, race, inp);
      if (!Replay.tvOn) Setup.telemetry(P, dt); // the engineer reads your driving, not the AI's
      Replay.sample(race);
      this.ghostUpdate(dt, P, race);
      if (S.online) { S.netT += dt; if (S.netT >= 0.05) { S.netT = 0; Net.send({ t: 's', k: Net.me, s: race.netState() }); } }
      if (S.online && race.phase === 'green') for (const c of race.cars) if (c.remote && performance.now() - (c.netSeen || S.netStart || (S.netStart = performance.now())) > 6000) { const key = c.remote; Net.players = Net.players.filter((p) => p.key !== key); if (race.adoptAI(c)) Hud.flash(`${c.driver.name} lost connection: the AI brings their car home`); }
      // retired: once the car has stopped, the rest of the race is classified and the results follow
      if (race.mode === 'race' && P.dnf && P.parked && !S.finishedAt) { race.endEarly(); S.finishedAt = performance.now() - 2000; }
      if (race.mode === 'race' && P.finished && !S.finishedAt) { S.finishedAt = performance.now(); if (S.online) Net.send({ t: 'fin', k: Net.me, time: P.finishTime }); }
      if (S.finishedAt && $('#results').hidden && !S.podiumDone) {
        const el = performance.now() - S.finishedAt, cer = Podium.eligible(race, S);
        if (cer && el > 4000) Podium.start(race, S); else if (!cer && el > 6000) Results.show(race);
      }
    }
    // draw the cars where they are between the last two physics steps, so uneven frame times don't show as judder
    const a = this.paused ? 1 : Math.min(1, S.acc * 360), real = [];
    for (const c of race.cars) {
      if (c._px === undefined || (c.x - c._px) ** 2 + (c.y - c._py) ** 2 > 400) continue; // skip teleports (reset, pit box)
      real.push(c, c.x, c.y, c.h);
      c.x = c._px + (c.x - c._px) * a; c.y = c._py + (c.y - c._py) * a; c.h = c._ph + angleDiff(c.h, c._ph) * a;
    }
    try {
      this.updateVisuals(dt, S, inp);
      if (Replay.tvOn) Replay.camera(this.camera, true); // live TV: the director's camera
      if (this.fireworks) this.fireworks.update(dt, this.audio);
      drawBigScreen(race, dt);
      this.render();
    } catch (err) { reportError(err); }
    finally { for (let k = 0; k < real.length; k += 4) { const c = real[k]; c.x = real[k + 1]; c.y = real[k + 2]; c.h = real[k + 3]; } }
    try { Hud.update(dt, S, inp); } catch (err) { reportError(err); }
    // safety net: a player car with broken numbers (or lost far off the circuit) goes straight back to the track
    if (!(Number.isFinite(P.x) && Number.isFinite(P.y) && Number.isFinite(P.vx) && Number.isFinite(P.h)) || (!P.pit && Math.abs(P.d) > 80)) this.resetPlayer(race, 'recovered');
  },
  // performance meter: fps and frame time over the last half second, plus a 2 s graph of frame times
  meter(ms) {
    if (!settings.showPerf || !this.session) return;
    const M = (this.pm = this.pm || { buf: new Float32Array(120), i: 0, t: 0 });
    M.buf[M.i++ % 120] = ms; M.t += ms;
    const g = $('#perf-g').getContext('2d'), W = 120, H = 28;
    g.clearRect(0, 0, W, H); g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(0, H - (16.7 / 50) * H, W, 1); g.fillRect(0, H - (33.3 / 50) * H, W, 1);
    for (let k = 0; k < 120; k++) { const v = M.buf[(M.i + k) % 120], hgt = Math.min(H, (v / 50) * H); g.fillStyle = v > 34 ? '#ff4d4d' : v > 20 ? '#ffd21f' : '#2bd46a'; g.fillRect(k, H - hgt, 1, hgt); }
    if (M.t < 500) return;
    let n = 0, sum = 0, worst = 0; for (let k = 1; k <= 30; k++) { const v = M.buf[(M.i - k + 1200) % 120]; if (v > 0) { n++; sum += v; worst = Math.max(worst, v); } }
    M.t = 0; const fps = n ? 1000 / (sum / n) : 0, el = $('#perf-fps');
    el.textContent = Math.round(fps) + ' fps'; el.className = fps >= 55 ? 'ok' : fps >= 35 ? 'meh' : 'bad';
    const F = this.fp || {};
    $('#perf-ms').textContent = `${(sum / Math.max(1, n)).toFixed(1)} ms · worst ${worst.toFixed(0)} · ${Math.round(1000 / (F.vs || 16.7))} Hz screen${F.cap === 2 ? ', half rate' : ''} · ${this.renderPx || ''} · ${this.softGPU ? 'NO GRAPHICS CARD (software)' : this.gpuName || 'GPU unknown'}`;
  },
  menuFrame(dt) {
    if (!this.previewCar || !this.previewTrack) return;
    this.previewT += dt * 0.12;
    // turntable: the camera holds still while the car turns; a drag spins it by hand and it carries on after a pause
    if (!this.spinDrag && performance.now() - (this.spinTouched || 0) > 2500) this.previewSpin += dt * 0.22;
    this.previewCar.grp.rotation.y = this.previewYaw + this.previewSpin;
    updateArms(this.previewCar); // the driver's hands on the wheel (in races this runs with the cars' updates)
    const c = this.previewCar.grp.position, T = this.previewTrack, i = this.previewSpot;
    // a long lens on the car: it fills the screen
    const asp = this.camera.aspect, vf = asp < 1.2 ? 26 + (1.2 - asp) * 32 : 26; // tall screens: a wider lens, so the camera needn't back off so far
    this.camera.fov = vf; this.camera.near = 0.3; this.camera.updateProjectionMatrix();
    if (this.fireworks) this.fireworks.update(dt, this.audio);
    drawBigScreen(null, dt);
    if (window.DEBUG_CAM) { const d = window.DEBUG_CAM; this.camera.position.set(c.x + d[0], d[1], c.z + d[2]); this.camera.lookAt(c.x + (d[3] || 0), d[4] ?? 0.5, c.z + (d[5] || 0)); }
    else {
      // the subject: the car's turning circle (it spins on the spot), with its driver in the cockpit. The camera backs off
      // just far enough to fit that across the screen (or up it, on a tall screen), from a little above, so the car fills the view
      const rad = 2.75, wid = 2 * rad + 0.3, ht = 1.3;
      const tv = Math.tan(vf * Math.PI / 360), th = tv * asp, fill = 0.84, band = innerHeight < 500 ? 0.56 : 0.64; // band: the height left between the menu bars
      const D = Math.max(wid / (2 * th * fill), ht / (2 * tv * band)), elev = 0.075; // low, near the car's own height: it looks bigger
      // from the grandstand side of the track, a little ahead of the car, looking across at the pit wall and the garages (no crowd)
      // never outside the barrier (a catch fence in front of the lens): where the track is too narrow for the distance, the
      // camera swings round to look along the track instead (cached until the spot or the screen changes)
      const key = T.spec.id + ':' + i + ':' + D.toFixed(2);
      if (this.menuCamKey !== key) {
        this.menuCamKey = key; let best = null;
        for (let ang = 0.5; ang <= 1.45 && !best; ang += 0.08) for (const sgn of [1, -1]) {
          const a = ang * sgn, dx = T.nx[i] * Math.cos(a) + T.tx[i] * Math.sin(a), dy = T.ny[i] * Math.cos(a) + T.ty[i] * Math.sin(a), hz = D * Math.cos(elev);
          const qx = T.px[i] + dx * hz, qy = T.py[i] + dy * hz; let bj = i, bd = 1e9;
          for (let k = -80; k <= 80; k++) { const j = (i + k + T.n) % T.n, dd = (T.px[j] - qx) ** 2 + (T.py[j] - qy) ** 2; if (dd < bd) { bd = dd; bj = j; } }
          const lat = (qx - T.px[bj]) * T.nx[bj] + (qy - T.py[bj]) * T.ny[bj];
          if (Math.abs(lat) < (lat >= 0 ? T.wallL[bj] : T.wallR[bj]) - 1.5) { best = { dx, dy }; break; }
        }
        this.menuCamDir = best || { dx: T.tx[i], dy: T.ty[i] }; // no room anywhere: straight along the track
      }
      const d = new THREE.Vector3(this.menuCamDir.dx, 0, -this.menuCamDir.dy).normalize(); // track y is world -z
      const look = new THREE.Vector3(c.x, c.y + 0.45, c.z);
      const p = look.clone().addScaledVector(d, D * Math.cos(elev)); p.y += D * Math.sin(elev);
      this.camera.position.copy(p); this.camera.lookAt(look);
    }
    if (this.sun) { this.sun.target.position.copy(c); this.sun.position.copy(c).addScaledVector(this.sunDir, 150); }
    if (this.grade) this.grade.uniforms.heatR.value = 0; // (no exhaust shimmer left over from a race)
  },
  applyPlayerControls(inp, P, race) {
    const S = this.session;
    P.assist.tc = settings.tc; P.assist.abs = settings.abs; P.assist.autoGear = settings.autoGear; P.assist.stab = settings.stab; P.assist.brakeAssist = !!settings.brakeAssist;
    if (inp.cameraPressed) { const modes = ['cockpit', 'tcam', 'chase', 'far']; S.camMode = modes[(modes.indexOf(S.camMode) + 1) % modes.length]; settings.camera = S.camMode; saveSettings(); }
    if (settings.aeroAuto) P.aeroReq = race.track.aeroZone[P.idx] === 1;
    else { if (inp.aeroPressed) P.aeroReq = !P.aeroReq; if (P.aeroReq && !P.aeroX && P.brake > 0.05) P.aeroReq = false; }
    P.overtakeOn = !!inp.overtake;
    if (inp.ersPressed) { P.ersMode = (P.ersMode + 1) % 3; Hud.flash(`ERS ${ERS_MODES[P.ersMode].name}`); }
    if (inp.biasFPressed) { P.bias = Math.min(0.62, P.bias + 0.005); Hud.flash(`Brake bias ${(P.bias * 100).toFixed(1)}%`); }
    if (inp.biasRPressed) { P.bias = Math.max(0.5, P.bias - 0.005); Hud.flash(`Brake bias ${(P.bias * 100).toFixed(1)}%`); }
    if (inp.pitPressed && (race.mode === 'race' || race.mode === 'practice') && !race.quali && !P.pit && !P.finished) {
      // each press cycles: box on Soft -> Medium -> Hard -> Intermediate -> Wet -> cancel
      const order = ['S', 'M', 'H', 'I', 'W', null], cur = order.indexOf(P.pitReq ?? null);
      let next = order[(cur + 1) % order.length]; if (next === P.compound && P.pitReq == null) next = order[(order.indexOf(next) + 1) % (order.length - 1)];
      race.requestPit(P, next); Radio.boxCall(next);
      Hud.banner(next ? `Box this lap: ${COMPOUNDS[next].name} tyres` : 'Pit stop cancelled', next ? 'info' : 'warn');
    }
    if (inp.resetPressed && (race.phase === 'green' || (race.phase === 'formation' && !P.formIn && !race.form.guide))) {
      if (P.dnf && race.mode === 'race') Hud.flash('Retired from the race');
      else if (P.pit && race.mode === 'race') Hud.flash('In the pit lane: the car drives itself until the pit exit');
      else this.resetPlayer(race);
    }
  },
  // what damage looks like: wing pieces hanging and dragging, a drooping rear flap, wheels leaning on bent suspension,
  // a flat tyre with sparks from the rim, smoke from a sick power unit. Parts that come off stay on the track as debris.
  damageVisuals(c, m, dt, near) {
    const D = c.dmg; if (!D) return;
    const bad = c.damageMode !== 'off' && c.damageLevel() > 0.12;
    if (!bad && !m.dv) return;
    if (!m.dv) {
      const cm = GFX.mats.carbon, g = new THREE.Group(), box = (w, h, d, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), cm); o.position.set(x, y, z); o.castShadow = true; g.add(o); return o; };
      // three.js +z is the car's right side
      const side = (z) => ({ plate: box(0.5, 0.26, 0.02, 2.32, 0.12, 0.86 * z), flap: box(0.85, 0.02, 0.24, 2.15, 0.05, 0.6 * z) });
      m.dv = { g, R: side(1), L: side(-1), rw: box(0.26, 0.02, 0.86, -2.42, 0.8, 0) };
      m.body.add(g);
    }
    const V = m.dv, t = performance.now() * 0.001, spd = Math.min(1, Math.max(0, c.vx) / 60), on = c.damageMode !== 'off';
    // parts that break off: pieces fly from where the damage happened; a broken corner loses its wheel
    if (on && near) this.flyingParts(c, m, D);
    // front wing halves (the code-built car has real flaps to remove; the imported body gets hanging pieces)
    for (const [k, h, z] of [['L', D.fwL, -1], ['R', D.fwR, 1]]) {
      const P = V[k], show = on && h < 0.6 && h > 0.12 && !m.fwParts; P.plate.visible = P.flap.visible = show; // under 0.12 that half has come off (it is lying on the track)
      if (show) { const j = Math.sin(t * 50 + c.x + z) * spd, drag = h < 0.25 ? 1 : 0; P.plate.rotation.set((0.35 + j * 0.08 + drag * 0.5) * z, 0.2 * z, 0.55 + j * 0.05 + drag * 0.4); P.flap.rotation.set((0.12 + j * 0.06 + drag * 0.25) * z, 0, -0.18 - drag * 0.2); P.flap.visible = h > 0.08; }
    }
    // rear wing flap: droops, then flaps in the airflow
    V.rw.visible = on && D.rw < 0.55 && D.rw > 0.1;
    if (V.rw.visible) V.rw.rotation.set(Math.sin(t * 31 + c.y) * 0.15 * spd * (D.rw < 0.25 ? 2 : 1), 0, -0.5 - (D.rw < 0.25 ? 0.5 : 0) + Math.sin(t * 23) * 0.12 * spd);
    // suspension and tyres per corner: sim FL, FR, RL, RR -> mesh wheel order FR, FL, RR, RL (+z is right)
    const W = [1, 0, 3, 2], piv = (i) => m.wheels[W[i]].parent;
    let roll = 0, pitch = 0;
    for (let i = 0; i < 4; i++) {
      const p = piv(i), zs = i % 2 === 0 ? -1 : 1, sus = on ? D.sus[i] : 1, flat = on ? 1 - D.tyre[i] : 0;
      p.rotation.x = zs * (1 - sus) * 0.55; // camber from a bent wishbone
      if (i >= 2) p.rotation.y = zs * (1 - sus) * 0.18; else p.rotation.y += zs * (1 - sus) * 0.18; // and toe
      if (p.userData.y0 === undefined) p.userData.y0 = p.position.y;
      p.scale.y = 1 - flat * 0.2; p.position.y = p.userData.y0 - flat * 0.09; // a flat tyre: squashed, the wheel down on its rim
      const lost = !!(m.lostWheel && m.lostWheel[i]); p.visible = !lost; if (lost) { roll += zs * 0.07; pitch += (i < 2 ? -1 : 1) * 0.05; } // a wheel gone: that corner on the ground
      if (near && (lost || (on && D.floor < 0.45)) && c.vx > 12 && this.particles.sets.spark && Math.random() < dt * (lost ? 60 : 25)) { // the car dragging: sparks from underneath
        const ch = Math.cos(c.h), sh = Math.sin(c.h), fx = lost ? (i < 2 ? 1.6 : -1.6) : (Math.random() - 0.5) * 2.4, ly = lost ? (i % 2 === 0 ? 0.7 : -0.7) : (Math.random() - 0.5) * 1.2;
        for (let q = 0; q < 3; q++) this.particles.spawn('spark', c.x + ch * fx - sh * ly, 0.03, -(c.y + sh * fx + ch * ly), c.vx * ch * 0.6 + (Math.random() - 0.5) * 5, 0.6 + Math.random() * 2.5, -(c.vx * sh * 0.6 + (Math.random() - 0.5) * 5));
      }
      roll += zs * flat * 0.035; pitch += (i < 2 ? -1 : 1) * flat * 0.02;
      if (near && flat > 0.4 && c.vx > 8 && Math.random() < dt * 40 && this.particles.sets.spark) { // sparks off the rim
        const ch = Math.cos(c.h), sh = Math.sin(c.h), fx = i < 2 ? 1.7 : -1.7, ly = i % 2 === 0 ? 0.75 : -0.75, wx = c.vx * ch, wy = c.vx * sh;
        for (let k = 0; k < 3; k++) this.particles.spawn('spark', c.x + ch * fx - sh * ly, 0.04, -(c.y + sh * fx + ch * ly), wx * 0.7 + (Math.random() - 0.5) * 5, 0.8 + Math.random() * 2.5, -(wy * 0.7 + (Math.random() - 0.5) * 5));
      }
    }
    m.body.rotation.x += roll; m.body.rotation.z += pitch;
    // power unit: white smoke when it is unwell, thick smoke when it fails
    const pu = on ? D.pu : 1;
    if (near && pu < 0.7 && this.particles.sets.smoke && Math.random() < dt * (pu < 0.3 || c.dnf === 'Power unit failure' ? 30 : 10)) {
      const ch = Math.cos(c.h), sh = Math.sin(c.h);
      this.particles.spawn('smoke', c.x - ch * 2.5, 0.75, -(c.y - sh * 2.5), -c.vx * ch * 0.25 + (Math.random() - 0.5), 0.8, c.vx * sh * 0.25 + (Math.random() - 0.5));
    }
  },
  // ---- pieces that come off a car: carbon from the wings, a whole wheel from a broken corner. They tumble, bounce, slide
  // to a stop and stay on the track (a pool of the most recent ones)
  flyingParts(c, m, D) {
    const prev = (m.prevD = m.prevD || { fwL: 1, fwR: 1, rw: 1, sus: [1, 1, 1, 1] });
    const shed = (key, lx, lz, n, big) => { // lx along the car, lz across (+z right in the car)
      for (let q = 0; q < n; q++) this.spawnPart(c, m, lx + (Math.random() - 0.5) * 0.4, lz * (0.5 + Math.random() * 0.5), big && q === 0 ? 'plate' : 'shard');
    };
    if (prev.fwL - D.fwL > 0.12) shed('fwL', 2.6, -0.8, Math.ceil((prev.fwL - D.fwL) * 8), D.fwL < 0.12);
    if (prev.fwR - D.fwR > 0.12) shed('fwR', 2.6, 0.8, Math.ceil((prev.fwR - D.fwR) * 8), D.fwR < 0.12);
    if (prev.rw - D.rw > 0.12) shed('rw', -2.4, 0, Math.ceil((prev.rw - D.rw) * 6), D.rw < 0.1);
    m.lostWheel = m.lostWheel || [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      if (D.sus[i] < DNF_SUS && !m.lostWheel[i]) { m.lostWheel[i] = true; this.spawnPart(c, m, i < 2 ? 1.7 : -1.7, i % 2 === 0 ? -0.8 : 0.8, 'wheel'); }
      if (D.sus[i] > 0.5 && m.lostWheel[i]) m.lostWheel[i] = false; // repaired (practice reset)
    }
    prev.fwL = D.fwL; prev.fwR = D.fwR; prev.rw = D.rw;
  },
  spawnPart(c, m, lx, lz, kind) {
    const F = (this.fparts = this.fparts || { list: [], max: 36 });
    if (!this.fpartGeo) {
      this.fpartGeo = { shard: new THREE.BoxGeometry(0.8, 0.03, 0.3), plate: new THREE.BoxGeometry(1.0, 0.35, 0.03), tyre: GFX.geo.tyreF, rim: GFX.geo.rimF };
    }
    let o;
    if (kind === 'wheel') { o = new THREE.Group(); const side = new THREE.Group(); o.add(side); side.add(new THREE.Mesh(this.fpartGeo.tyre, GFX.mats.tyre[c.compound] || GFX.mats.tyre.M)); side.add(new THREE.Mesh(this.fpartGeo.rim, GFX.mats.rim)); o.traverse((x) => (x.castShadow = true)); }
    else { const mat = Math.random() < 0.5 ? GFX.mats.carbon : (this.fpartMats = this.fpartMats || {})[c.team.id] || (this.fpartMats[c.team.id] = new THREE.MeshStandardMaterial({ color: c.team.c1, roughness: 0.4 })); o = new THREE.Mesh(this.fpartGeo[kind], mat); o.castShadow = true; o.scale.setScalar(0.6 + Math.random() * 0.7); }
    m.grp.updateMatrixWorld(true);
    o.position.copy(m.grp.localToWorld(new THREE.Vector3(lx, kind === 'wheel' ? 0.36 : 0.25, lz)));
    const ch = Math.cos(c.h), sh = Math.sin(c.h), vx = c.vx * ch - c.vy * sh, vy = c.vx * sh + c.vy * ch, side = lz >= 0 ? 1 : -1; // side +1 = the car's right
    const kick = kind === 'wheel' ? 6 : 4;
    const v = new THREE.Vector3(vx * (0.55 + Math.random() * 0.3) + (Math.random() - 0.5) * kick + sh * side * kick, 2 + Math.random() * (kind === 'wheel' ? 4 : 5), -(vy * (0.55 + Math.random() * 0.3) + (Math.random() - 0.5) * kick) - ch * side * kick);
    o.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    this.worldRoot.add(o);
    F.list.push({ o, v, w: new THREE.Vector3((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18), r: kind === 'wheel' ? 0.36 : 0.03, wheel: kind === 'wheel', rest: false, t: 0 });
    while (F.list.length > F.max) { const old = F.list.shift(); old.o.parent && old.o.parent.remove(old.o); }
  },
  partsUpdate(dt) {
    const F = this.fparts; if (!F) return;
    for (const p of F.list) {
      if (p.rest) continue;
      p.t += dt; p.v.y -= 9.8 * dt; p.o.position.addScaledVector(p.v, dt);
      p.o.rotation.x += p.w.x * dt; p.o.rotation.y += p.w.y * dt; p.o.rotation.z += p.w.z * dt;
      const gy = GFX.groundAt && App.session ? groundUnder(App.session.race.track, p.o.position.x, -p.o.position.z) : 0;
      if (p.o.position.y < p.r + gy) { // hits the ground: bounce, lose speed, spin less
        p.o.position.y = p.r + gy; if (p.v.y < 0) p.v.y = -p.v.y * (p.wheel ? 0.45 : 0.25);
        p.v.x *= p.wheel ? 0.9 : 0.6; p.v.z *= p.wheel ? 0.9 : 0.6; p.w.multiplyScalar(p.wheel ? 0.85 : 0.5);
        if (!p.wheel) { p.o.rotation.x *= 0.5; p.o.rotation.z *= 0.5; } // pieces settle flat
        else { p.o.rotation.x = Math.PI / 2 * Math.sign(p.o.rotation.x || 1) * 0.95; } // a wheel ends up on its side
        if (p.v.length() < 0.6 && Math.abs(p.v.y) < 0.8) { p.rest = true; if (!p.wheel) p.o.rotation.set(0, p.o.rotation.y, 0); p.o.position.y = gy + (p.wheel ? 0.18 : 0.02); }
      }
    }
  },
  ensureDebris() {
    if (this.debris) return this.debris;
    const N = 240, shard = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.015, 0.12), GFX.mats.carbon, N); shard.count = 0; shard.castShadow = true; this.worldRoot.add(shard);
    return (this.debris = { shard, k: 0, N, m4: new THREE.Matrix4(), q: new THREE.Quaternion(), e: new THREE.Euler() });
  },
  spawnDebris(c) {
    const D = this.ensureDebris(), n = 4 + Math.floor(Math.min(8, c.impact / 6));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.5 + Math.random() * 5, sc = 0.5 + Math.random() * 1.4;
      D.e.set(0, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.3); D.q.setFromEuler(D.e);
      D.m4.compose(new THREE.Vector3(c.x + Math.cos(a) * r, 0.012, -(c.y + Math.sin(a) * r)), D.q, new THREE.Vector3(sc, 1, sc * (0.6 + Math.random())));
      D.shard.setMatrixAt(D.k, D.m4); D.k = (D.k + 1) % D.N; D.shard.count = Math.max(D.shard.count, D.k || D.N);
    }
    D.shard.instanceMatrix.needsUpdate = true; D.shard.boundingSphere = null; // (its bounds are worked out again: pieces from a later crash elsewhere were culled with the first one's)
    if (this.particles.sets.smoke) for (let i = 0; i < 6; i++) this.particles.spawn('smoke', c.x + (Math.random() - 0.5) * 2, 0.4, -c.y + (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 3, 1, (Math.random() - 0.5) * 3);
  },
  // the safety car: a silver road car with a roof light bar that flashes orange
  scMesh(on) {
    if (!on) { if (this.sc) this.sc.grp.visible = false; return; }
    if (!this.sc) {
      const g = new THREE.Group(), silver = new THREE.MeshPhysicalMaterial({ color: 0xb9c0c8, metalness: 0.6, roughness: 0.3, clearcoat: 1 }), dark = new THREE.MeshStandardMaterial({ color: 0x111418, roughness: 0.3 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(4.5, 0.62, 1.95).translate(0, 0.55, 0), silver); body.castShadow = true; g.add(body);
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 1.7).translate(-0.35, 1.1, 0), dark); g.add(cabin);
      const wingR = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.06, 1.8).translate(-2.15, 1.05, 0), dark); g.add(wingR);
      for (const [x, z] of [[1.45, 0.92], [1.45, -0.92], [-1.4, 0.92], [-1.4, -0.92]]) { const w = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.28, 18).rotateX(Math.PI / 2), dark); w.position.set(x, 0.36, z); g.add(w); }
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.12, 1.3).translate(-0.3, 1.42, 0), new THREE.MeshStandardMaterial({ color: 0x331a00, emissive: 0xff9800, emissiveIntensity: 0 })); g.add(bar);
      const text = canvasTex(256, 64, (c, w, h) => { c.fillStyle = '#0b1a3a'; c.fillRect(0, 0, w, h); c.fillStyle = '#fff'; c.font = '800 38px "Saira Condensed", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('SAFETY CAR', w / 2, h / 2 + 2); });
      for (const z of [0.99, -0.99]) { const t = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.42), new THREE.MeshStandardMaterial({ map: text, roughness: 0.5 })); t.position.set(0.2, 0.62, z); if (z < 0) t.rotation.y = Math.PI; g.add(t); }
      this.sc = { grp: g, bar };
    }
    this.sc.grp.visible = true; if (!this.sc.grp.parent) this.worldRoot.add(this.sc.grp);
  },
  // on-screen touch controls for the current settings (rebuilt straight away when a touch setting changes mid-session)
  setupTouch(first) {
    this.touchOn = settings.touch === 'on' || (settings.touch === 'auto' && IS_TOUCH);
    $('#touch').hidden = !this.touchOn; document.body.classList.toggle('touch', this.touchOn); if (this.session) MouseWheel.show(!this.touchOn); document.body.dataset.tl = settings.touchSteer === 'buttons' ? ({ split: 'asplit', std: 'std', swap: 'aswap' }[settings.touchLayout || 'split'] || 'asplit') : settings.touchLayout || 'split';
    if (!this.touchOn) { $('#touch').innerHTML = ''; this.input.tiltMode = false; return; }
    this.input.buildTouch($('#touch'), settings); this.input.lastDevice = 'touch';
    if (first) { const el = document.documentElement; if (el.requestFullscreen) el.requestFullscreen().then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {}); }
  },
  // rear-view mirrors: live pictures on High/Ultra with Mirrors on, plain glass otherwise (switchable mid-session)
  setupMirrors(car) {
    const S = this.session; if (!S || !car || !car.mesh) return;
    if (S.mirror) { S.mirror.sides.forEach((sd) => { sd.rt.dispose(); sd.glass.material = sd.glass.userData.orig || sd.glass.material; }); S.mirror = null; }
    if (!(settings.mirrors && settings.quality >= 1)) return;
    const sides = car.mesh.mirrors.map((glass, k) => {
      const rt = new THREE.WebGLRenderTarget(384, 128, { type: THREE.HalfFloatType });
      rt.texture.repeat.x = -1; rt.texture.offset.x = 1; rt.texture.wrapS = THREE.RepeatWrapping; // mirror image
      glass.userData.orig = glass.userData.orig || glass.material;
      glass.material = new THREE.MeshBasicMaterial({ map: rt.texture, color: 0xdfe6ee, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 });
      return { glass, rt, cam: new THREE.PerspectiveCamera(30, 3, 0.2, 1500), side: k === 0 ? 1 : -1 };
    });
    S.mirror = { sides, n: 0 };
  },
  // a setting changed while driving: apply it now instead of at the next session
  applyLive(key) {
    const S = this.session; if (!S) return;
    const P = S.race.player;
    if (['touch', 'touchSteer', 'touchLayout', 'touchSize', 'analogPedals', 'autoGear', 'aeroAuto'].includes(key)) this.setupTouch(false);
    else if (key === 'quality') { GFX.maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy(), (IS_TOUCH ? [2, 4, 8, 16] : [2, 4, 16, 16])[settings.quality] || 16); this.setupComposer(); this.resize(); this.setupRealism(P); this.setupMirrors(P); this.loadHQ(); if (settings.quality === 0) liteMaterials(this.worldRoot); }
    else if (key === 'mirrors') this.setupMirrors(P);
    else if (key === 'ao') { this.setupComposer(); this.resize(); }
    else if (key === 'mouseSteer') MouseWheel.show(!this.touchOn);
    else if (key === 'damage') { if (!S.online) S.race.cars.forEach((c) => (c.damageMode = settings.damage)); Hud.flash({ off: 'Damage off', visual: 'Damage: visual only', real: 'Damage: realistic' }[settings.damage]); }
    else if (key === 'tod') Hud.flash('Time of day changes at the next session');
  },
  // may the setup change now? Practice, time trial and the grid: yes; once a race is under way: no (it applies next session)
  setupAllowed() { const S = this.session; if (!S) return true; const r = S.race; return !(r.mode === 'race' && r.phase === 'green'); },
  setupLockText() { return 'Car setup is locked during the race: it applies next session'; },
  // the formation lap: your grid box lit up on the road (with your grid position in it) until the grid has formed
  gridMark(on) {
    const S = this.session; if (!S) return;
    if (!on) { if (S.gridMark) S.gridMark.visible = S.gridTag.visible = false; return; }
    const race = S.race, P = race.player, T = race.track, b = P.box;
    if (!S.gridMark) {
      const tex = canvasTex(256, 112, (g, w, h) => {
        g.fillStyle = 'rgba(255,210,31,0.16)'; g.fillRect(0, 0, w, h);
        g.strokeStyle = '#ffd21f'; g.lineWidth = 7; g.strokeRect(4, 4, w - 8, h - 8);
        g.save(); g.translate(w * 0.5, h / 2); g.rotate(Math.PI / 2); g.fillStyle = 'rgba(255,210,31,0.9)'; g.font = 'bold 54px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(`P${P.gridPos}`, 0, 0); g.restore();
      }, { clamp: true });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(6.2, 2.7), decal(new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }), 6));
      m.rotation.x = -Math.PI / 2; m.renderOrder = 2;
      const i = b.i, x = T.px[i] + T.nx[i] * b.d + T.tx[i] * 0.15, y = T.py[i] + T.ny[i] * b.d + T.ty[i] * 0.15;
      m.rotation.z = Math.atan2(T.ty[i], T.tx[i]); m.position.copy(W(x, y, groundUnder(T, x, y) + 0.03));
      this.worldRoot.add(m); S.gridMark = m;
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: canvasTex(128, 96, (g, w, h) => {
        g.fillStyle = 'rgba(10,12,16,0.8)'; g.beginPath(); g.roundRect ? g.roundRect(8, 4, w - 16, 54, 12) : g.rect(8, 4, w - 16, 54); g.fill();
        g.fillStyle = '#ffd21f'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(`P${P.gridPos}`, w / 2, 33);
        g.beginPath(); g.moveTo(w / 2 - 18, 64); g.lineTo(w / 2 + 18, 64); g.lineTo(w / 2, 92); g.closePath(); g.fill();
      }), transparent: true, depthWrite: false, toneMapped: false, sizeAttenuation: false })); // the same size on screen however far away
      tag.scale.set(0.1, 0.075, 1); tag.position.copy(m.position).add(new THREE.Vector3(0, 2.2, 0)); tag.renderOrder = 3; tag.visible = false;
      this.worldRoot.add(tag); S.gridTag = tag;
    }
    S.gridMark.visible = true;
  },
  skipFormation() {
    const S = this.session; if (!S || S.race.phase !== 'formation') return;
    S.race.skipFormation(); this.handleEvents(S.race);
    for (const c of S.race.cars) { c._px = c.x; c._py = c.y; c._ph = c.h; }
    if (this.paused) this.togglePause(false);
  },
  // back on the racing line, standing still, with every sliding/pit state cleared and the camera behind the car
  resetPlayer(race, why) {
    const P = race.player, T = race.track, S = this.session;
    let i = P.idx; if (!Number.isFinite(i) || i < 0) { const q = trackDistance(T, Number.isFinite(P.x) ? P.x : T.px[0], Number.isFinite(P.y) ? P.y : T.py[0], -1, 0, 2); i = q.i >= 0 ? q.i : 0; }
    const d0 = Number.isFinite(P.dist) ? P.dist : 0;
    if (P.pit) { P.pit = null; P.limiter = false; }
    P.pitReq = null;
    P.place(i, T.lineO[i], 0); P.dist = d0; P.lastS = P.s;
    Object.assign(P, { slipF: 0, slipR: 0, lockF: false, lockR: false, spin: false, impact: 0, kerbHit: 0, reverse: false, stopT: 0, throttle: 0, brake: 0, axS: 0, ay: 0, surface: 'tarmac', gear: 1, rpm: 4000 });
    for (const k of ['tempF', 'tempR', 'wear', 'soc']) if (!Number.isFinite(P[k])) P[k] = { tempF: 85, tempR: 85, wear: 0, soc: SOC_MAX * 0.5 }[k];
    // practice and time trial: a reset is a trip back to the garage, so the car is repaired and the tyres are brought back to temperature
    if (race.mode !== 'race') { P.repairAll(); P.dmgSaid = null; P.tempF = P.tempR = 90; }
    P._px = P.x; P._py = P.y; P._ph = P.h;
    if (P.mesh) P.mesh.grp.visible = true;
    if (S) S.camSmooth = null;
    if (race.mode !== 'race') P.lapValid = false;
    Hud.flash(why === 'recovered' ? 'Car recovered to the track' : race.mode !== 'race' ? 'Car reset and repaired' : 'Car reset to track');
  },
  handleEvents(race) {
    const S = this.session;
    for (const e of race.events) {
      if (e.type === 'radio') { if (e.car === race.player) Radio.say(e.text, 2); continue; } // the engineer's strategy calls
      Radio.event(e, race); Ach.liveCheck(race, e);
      if (e.type === 'light') { if (e.n > 0) this.audio.beep(520, 0.15, 0.2); if (e.n === 1 && !this.touchOn) Hud.banner('← → steer · A accelerate · D brake', 'info'); }
      else if (e.type === 'go') { this.audio.beep(880, 0.3, 0.25); Hud.banner('Lights out', 'go'); this.audio.cheer(0.8); }
      else if (e.type === 'formation') { Hud.banner(e.auto ? 'Formation lap' : 'Formation lap: follow the car ahead · no overtaking', 'info'); Radio.say(`Formation lap. Keep heat in the tyres, weave on the straights. You line up P${race.player.gridPos}.`, 2); }
      else if (e.type === 'formguide') Hud.banner(`Lining up in your grid slot · P${race.player.gridPos}`, 'info');
      else if (e.type === 'formdone') { if (this.session) this.session.camSmooth = null; this.gridMark(false); Hud.banner('Grid formed: watch the lights', 'info'); }
      else if (e.type === 'msg' && e.car === race.player) Hud.banner(e.text, e.kind);
      else if (e.type === 'damage' && e.car === race.player) { Hud.banner(e.text.split('. ')[0].replace(/[.!]$/, ''), 'warn'); if (settings.haptics && navigator.vibrate) try { navigator.vibrate(60); } catch (x) { /* no vibration */ } }
      else if (e.type === 'dnf' && e.car !== race.player && race.mode === 'race') Hud.flash(`${e.car.driver.abbr || e.car.driver.code} retires: ${e.reason.toLowerCase()}`);
      else if (e.type === 'rainstart') Hud.banner('Rain is starting to fall', 'warn');
      else if (e.type === 'rainstop') Hud.banner('Rain has stopped: the track will dry', 'info');
      else if (e.type === 'yellow') Hud.banner(`Yellow flag · sector ${e.sector}`, 'warn');
      else if (e.type === 'vsc') Hud.banner('Virtual Safety Car deployed: slow to the delta', 'warn');
      else if (e.type === 'sc') { Hud.banner('SAFETY CAR deployed: no overtaking, close up behind', 'warn'); this.scMesh(true); }
      else if (e.type === 'scin') Hud.banner('Safety car in this lap: get ready for the restart', 'info');
      else if (e.type === 'scend') { Hud.banner('Green flag: racing resumes', 'go'); this.scMesh(false); }
      else if (e.type === 'vscending') Hud.banner('VSC ending', 'info');
      else if (e.type === 'vscend') Hud.banner('Green flag: racing resumes', 'go');
      else if (e.type === 'blue') Hud.banner(`Blue flag: let ${e.car.driver.abbr || e.car.driver.code} through`, 'info');
      else if (e.type === 'pitentry' && e.car === race.player && !e.teleport) Hud.banner(race.mode === 'practice' ? 'Pit lane: the car drives itself to your box · Reset cancels' : 'Pit lane: limiter on, the car drives itself to your box', 'info');
      else if (e.type === 'pitdone' && e.car === race.player) Hud.banner(`Stop ${e.time.toFixed(1)} s · ${COMPOUNDS[e.compound].name} tyres fitted`, 'go');
      else if (e.type === 'pitexit' && e.car === race.player) Hud.banner('Rejoining the track', 'info');
      else if (e.type === 'pitdone' && e.car !== race.player && Math.abs(race.player.dist - e.car.dist) < race.track.length * 0.5) Hud.flash(`${e.car.driver.abbr || e.car.driver.code} pits: ${COMPOUNDS[e.compound].name}`);
      else if (e.type === 'lap' && e.car === race.player) {
        Hud.lapDone(e, race);
        // the engineer looks at the lap: in practice and time trial, the finding on the radio (the setup screen shows the fix)
        { const P = race.player; P.teleLast = P.tele; P.tele = null;
        if ((race.mode === 'practice' || (race.mode === 'trial' && !race.quali)) && e.valid) { const adv = Setup.advise(P); if (adv && adv.change && Math.random() < 0.7) Radio.say(adv.text + ' Change it in the car setup.', 1); } }
        if (race.mode === 'trial' && e.valid && S.ghost && e.time < S.ghost.best) {
          S.ghost.best = e.time; S.ghost.data = S.ghostRec.slice();
          store.set('tt.' + race.track.spec.id, { time: e.time, ghost: S.ghost.data, layout: race.track.layout });
        }
        if (race.mode === 'practice' && e.valid) {
          const k = 'pr.' + race.track.spec.id, pb = store.get(k, null);
          if (!pb || (pb.layout || 1) !== race.track.layout || e.time < pb.time) { store.set(k, { time: e.time, layout: race.track.layout }); $('#h-pb-wrap').hidden = false; $('#h-pb').textContent = fmtTime(e.time); if (pb) Hud.flash('New practice best'); }
        }
        S.ghostRec = []; S.ghostT = 0;
        if (race.quali && race.player.lapTimes.length >= 2 && !S.qualiDone) { S.qualiDone = true; setTimeout(() => { if (this.session === S) { if (this.cfg && this.cfg.wkSession) Weekend.endSession(race); else Career.finishQuali(race); } }, 1800); }
      } else if (e.type === 'finish' && e.car === race.player) { Hud.banner(`Chequered flag: P${e.pos}`, 'go'); this.audio.cheer(e.pos <= 3 ? 1.4 : 1); if (race.mode === 'race' && !this.fireworks) { this.fireworks = this.fwReady || new Fireworks(this.worldRoot, race.track, GFX.mainStand); this.fireworks.pts.visible = true; this.fwReady = null; } }
    }
    race.events.length = 0;
    Radio.frame(race);
  },
  ghostUpdate(dt, P, race) {
    const S = this.session; if (!S.ghost) return;
    if (P.lap >= 1) {
      S.ghostT += dt;
      if (S.ghostRec.length === 0 || S.ghostT - S.ghostRec.length * 0.05 >= 0) S.ghostRec.push(+P.x.toFixed(2), +P.y.toFixed(2), +P.h.toFixed(3));
    }
    const g = S.ghost, d = g.data;
    if (d && P.lap >= 1) {
      const f = (race.time - P.lapStart) / 0.05, i = Math.floor(f), k = f - i;
      if ((i + 1) * 3 + 2 < d.length) {
        const x = lerp(d[i * 3], d[i * 3 + 3], k), y = lerp(d[i * 3 + 1], d[i * 3 + 4], k), h = d[i * 3 + 2] + angleDiff(d[i * 3 + 5], d[i * 3 + 2]) * k;
        g.mesh.grp.visible = true; poseOnRoad(g.mesh.grp, race.track, x, y, h);
      } else g.mesh.grp.visible = false;
    } else g.mesh.grp.visible = false;
  },
  updateVisuals(dt, S, inp) {
    const race = S.race, P = race.player, T = race.track;
    // lights gantry
    this.lightMats.forEach((m, k) => { const on = race.phase !== 'green' && race.lightsOn > k; m.emissiveIntensity = on ? 8 : 0; m.color.setHex(on ? 0xff3030 : 0x1a0000); });
    if (race.sc && !race.sc.gone) { if (!this.sc || !this.sc.grp.visible) this.scMesh(true); poseOnRoad(this.sc.grp, race.track, race.sc.x, race.sc.y, race.sc.h); this.sc.bar.material.emissiveIntensity = performance.now() % 500 < 250 ? 6 : 0.5; }
    else if (this.sc && this.sc.grp.visible) this.sc.grp.visible = false;
    const farK = (2 * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, this.renderer.domElement.height); // metres per pixel, per metre of distance
    for (const c of race.cars) {
      const m = c.mesh;
      poseOnRoad(m.grp, race.track, c.x, c.y, c.h, Replay.on ? null : c.idx);
      m.body.rotation.z = clamp(c.axS * 0.0016, -0.02, 0.012);
      m.body.rotation.x = clamp((c.ayR ?? c.ay) * 0.0011, -0.025, 0.025);
      // the driver's head leans with lateral load and nods under braking
      m.helmet.rotation.x = lerp(m.helmet.rotation.x, clamp(c.ay * 0.006, -0.22, 0.22), Math.min(1, dt * 8));
      m.helmet.rotation.z = lerp(m.helmet.rotation.z, clamp(c.axS * 0.004, -0.14, 0.08), Math.min(1, dt * 8));
      m.body.position.y = -Math.min(0.02, c.vx * c.vx * 0.0000025) + (c.kerbHit ? (Math.random() - 0.5) * 0.012 : 0);
      m.wheels.forEach((w) => (w.rotation.z = -c.wheelAng));
      // spokes blur into a disc at speed
      const bl = clamp((Math.abs(c.vx) - 12) / 30, 0, 0.92);
      m.blurs.forEach((b) => { b.visible = bl > 0.02; b.material.opacity = bl; });
      m.steer.forEach((s) => (s.rotation.y = c.delta));
      // steering wheel turns ~100 degrees each way at full lock; arms follow the grips
      m.swSpin.rotation.x = -(c.delta / c.p.maxSteer) * 1.75 + (c.isPlayer && c.kerbHit ? (Math.random() - 0.5) * 0.05 * c.kerbHit : 0) + (c.isPlayer && c.lockF ? (Math.random() - 0.5) * 0.02 : 0);
      // level of detail: on the lowest quality, distant drivers are hidden and arms only animate nearby
      const far = dx0(c, P), lod = settings.quality === 0 ? 70 : 220;
      if (m.avatar) m.avatar.root.visible = c === P || far < lod;
      // the 173k-triangle body only for your own car (and the car a replay follows): the 25k body looks the same from the cockpit or chase
      if (m.modelBody && m.modelBody.userData.lod) { const li = c === P || c === this.rpFocus ? 0 : 1; for (const pm of m.modelBody.userData.parts || [m.modelBody]) pm.geometry = pm.userData.lod[li]; } // the detailed body only close up (closer still on Low and Medium)
      if (c === P || (!m.isFar && far < Math.min(150, lod))) updateArms(m); // only where the driver is drawn
      // active aero: flaps open in X-mode
      const fl = c.aeroX ? 1 : 0; m.aeroT = lerp(m.aeroT || 0, fl, Math.min(1, dt * 8));
      m.flapPivot.rotation.z = -0.45 + m.aeroT * 0.38;
      m.fw[0].rotation.z = m.aeroT * 0.18; m.fw[1].rotation.z = m.aeroT * 0.26;
      // the rear light blinks when harvesting and in the wet; on your own car (right in front of the chase camera) only in the wet
      m.rainLight.material.emissiveIntensity = ((c.harvesting && c !== P) || race.env.wet > 0.3) && (performance.now() % 400 < 200) ? 6 : 0;
      // brake discs glow under heavy braking
      m.brakeT = clamp(m.brakeT + (c.brake * Math.max(0, c.vx) * 0.0006 - m.brakeT * 0.35) * dt * 10, 0, 1);
      m.discs.forEach((dsc) => (dsc.material.emissiveIntensity = Math.max(0, m.brakeT - 0.3) * 6));
      // distant cars: the driver, steering wheel, mirrors, discs and nuts go out of view (they can't be seen anyway), and
      // from further out the car stops casting a shadow. Detail goes on a camera layer that isn't drawn, so nothing
      // that sets visibility each frame fights it
      if (m.detail) {
        const d0 = c === P ? 0 : dx0(c, P), fd = (IS_TOUCH ? [12, 15, 18, 22] : [20, 30, 40, 40])[settings.quality] || 40, far = m.isFar ? d0 > fd * 0.8 : d0 > fd, noSh = m.noShadow ? d0 > 60 : d0 > 75; // detail drops sooner on Low and Medium
        if (far !== !!m.isFar) { m.isFar = far; for (const o of m.detail) o.layers.set(far ? 1 : 0); farDetach(m, far); }
        if (noSh !== !!m.noShadow) { m.noShadow = noSh; for (const o of m.shadowed) o.castShadow = !noSh; if (m.farCar) m.farCar.paint.castShadow = m.farCar.rest.castShadow = !noSh; }
        // further still, once a pixel covers about 5 cm of the car (so it goes by the camera, its zoom and the size of the
        // picture): two light shapes instead of the whole car. A damaged car keeps its real parts
        if (m.farCar) { const cp = this.camera.position, px = Math.hypot(m.grp.position.x - cp.x, m.grp.position.y - cp.y, m.grp.position.z - cp.z) * farK; showFarCar(m, !!m.isFar && !m.dv && c !== this.rpFocus && px > FAR_PX * (m.farCar.on ? 1 : 1.12)); }
      }
      m.frontWingOk = c.wingHealth;
      this.damageVisuals(c, m, dt, c === P || dx0(c, P) < 160);
      // a badly damaged front wing loses its flaps and one endplate until it is replaced in the pits
      const broken = c.wingHealth < 0.5;
      if (m.fwParts && broken !== !!m.wingBroken) { m.wingBroken = broken; m.fw.forEach((g) => (g.visible = !broken)); m.fwParts.end.visible = !broken; if (broken && this.particles.sparks) this.particles.sparks(c); }
      // big hits throw carbon pieces onto the track (they stay for the session)
      const hitPk = c.impactPeak || 0;
      if (hitPk > 12 && (c === P || Math.hypot(c.x - P.x, c.y - P.y) < 250)) { this.spawnDebris(Object.assign(Object.create(c), { impact: hitPk })); const dd = Math.hypot(c.x - P.x, c.y - P.y); if (c !== P && hitPk > 14 && dd < 150 && performance.now() - (c.crashSnd || 0) > 500) { c.crashSnd = performance.now(); this.audio.crash(hitPk, Math.max(0.15, 1 - dd / 150)); } }
      if (c !== P) c.impactPeak = 0; // the player's is cleared after the sound below
      // particles near the camera
      const dx = c.x - P.x, dy = c.y - P.y;
      if (dx * dx + dy * dy < 160 * 160) { this.particles.emitFor(c, dt); if (this.skids && !Replay.on) this.skids.update(c); }
    }
    this.particles.update(dt); this.partsUpdate(dt);
    PitCrew.update(dt, race, this.audio, this.camera.position, this.camera);
    this.weatherVisuals(dt, race);
    Crowd.update(dt, race, P);
    // camera
    const cam = this.camera, O = S.orbit, mode = O && O.on ? 'orbit' : S.camMode;
    if (O) this.orbitEase(O, dt);
    const fwd = new THREE.Vector3(Math.cos(P.h), 0, -Math.sin(P.h));
    S.camY = S.camY == null || Math.abs(S.camY - P.mesh.grp.position.y) > 6 ? P.mesh.grp.position.y : S.camY + (P.mesh.grp.position.y - S.camY) * (1 - Math.exp(-dt * 8)); // steady over crests
    const base = new THREE.Vector3(P.x, S.camY, -P.y);
    P.mesh.helmet.visible = P.mesh.visor.visible = P.mesh.shoulders.visible = mode !== 'cockpit';
    if (this.grade) {
      // lens effects (speed blur, fringe, vignette) can be switched off in Settings → Graphics; TV cameras use a trace
      const lens = settings.lens !== false;
      this.grade.uniforms.speed.value = lens && race.phase === 'green' ? clamp((P.vx - 45) / 45, 0, 1) * (mode === 'far' ? 0.4 : mode === 'tcam' ? 0.25 : 1) : 0;
      this.grade.uniforms.vig.value = lens ? 0.3 : 0;
    }
    this.heatHaze = settings.heat && settings.quality >= 2 && mode !== 'cockpit';
    S.shake = lerp(S.shake, (P.kerbHit ? 0.006 * P.kerbHit : 0) + Math.min(0.002, P.vx * 0.00002) + (P.lockF || P.lockR ? 0.0025 : 0) + clamp(((P.frontSat || 0) - 0.9) * 0.01, 0, 0.0015), 0.2);
    const look = inp.lookBack ? Math.PI : 0;
    if (mode === 'orbit') {
      // free camera: dragged round the car by a finger or the mouse, pinch or scroll to zoom
      const a = P.h + Math.PI + O.yaw, d = O.dist, tgt = new THREE.Vector3(P.x, base.y + 0.7, -P.y);
      cam.position.set(P.x + Math.cos(a) * d * Math.cos(O.pitch), base.y + 0.7 + d * Math.sin(O.pitch), -(P.y + Math.sin(a) * d * Math.cos(O.pitch)));
      cam.up.set(0, 1, 0); cam.lookAt(tgt); cam.fov = settings.fov; cam.near = 0.1; S.camSmooth = null;
    } else if (mode === 'cockpit' || mode === 'tcam') {
      // driver's eye: back from the wheel and high enough that the halo's top bar sits below the horizon, so the road
      // ahead, the next corner and the cars in front show above it (at eye level with the bar, it hid everything past
      // about 12 m); looking a little down keeps the wheel in view
      const local = mode === 'cockpit' ? new THREE.Vector3(-0.15, 1.0 - clamp(P.axS, -40, 30) * 0.0006, clamp(P.ay, -50, 50) * 0.0009) : new THREE.Vector3(-0.35, 1.22, 0);
      local.y += (Math.random() - 0.5) * S.shake; local.z += (Math.random() - 0.5) * S.shake;
      P.mesh.body.updateMatrixWorld(); P.mesh.grp.updateMatrixWorld();
      const wp = local.applyMatrix4(P.mesh.body.matrixWorld);
      cam.position.copy(wp);
      const yaw = P.h + look + clamp(P.r * 0.04, -0.08, 0.08) * (mode === 'cockpit' ? 1 : 0);
      const tgt = wp.clone().add(new THREE.Vector3(Math.cos(yaw), (mode === 'cockpit' ? -0.1 : -0.09) + Math.tan(P.mesh.grp.rotation.z), -Math.sin(yaw))); // climbs and drops tilt the view
      cam.up.set(0, 1, 0); cam.lookAt(tgt);
      cam.rotateZ(-P.mesh.body.rotation.x * 0.6 - P.mesh.grp.rotation.x); // and so does the banking
      cam.fov = settings.fov; cam.near = mode === 'cockpit' ? 0.06 : 0.12;
    } else if (P.pit && GFX.pit && (P.pit.phase === 'stop' || P.pit.phase === 'parked' || P.pit.phase === 'queue' || (P.pit.phase === 'in' && P.pit.box - P.pit.s < 30) || (P.pit.phase === 'out' && P.pit.s < P.pit.box + 12))) {
      // TV angle on the pit box: from the fast-lane side, ahead of the car, looking back across the crew at the garage
      const G = GFX.pit, b = P.pit.box, eye = G.at(b + 7.5, G.P.workDist - 5.5, 2.4), tgt = G.at(b - 0.4, G.P.workDist + 0.8, 0.6);
      cam.position.lerp(eye, S.pitCam ? Math.min(1, dt * 3) : 1); S.pitCam = true; cam.up.set(0, 1, 0); cam.lookAt(tgt); cam.fov = 50; cam.near = 0.1;
    } else {
      S.pitCam = false;
      const dist = mode === 'chase' ? 7.2 : 11.5, hgt = mode === 'chase' ? 2.3 : 3.6;
      if (!S.camSmooth) S.camSmooth = { h: P.h };
      S.camSmooth.h += angleDiff(P.h + look, S.camSmooth.h) * (1 - Math.exp(-dt * 7)); // same feel at any frame rate
      const ch = S.camSmooth.h, back = new THREE.Vector3(-Math.cos(ch), 0, Math.sin(ch));
      cam.position.copy(base).addScaledVector(back, dist).add(new THREE.Vector3(0, hgt, 0));
      cam.up.set(0, 1, 0);
      cam.lookAt(base.clone().addScaledVector(fwd, look ? -3 : 3).add(new THREE.Vector3(0, 0.9, 0)));
      cam.fov = settings.fov + Math.min(8, P.vx * 0.06); cam.near = 0.3;
    }
    cam.updateProjectionMatrix();
    if (this.grade) {
      const U = this.grade.uniforms; U.heatT.value += dt; U.aspect.value = innerWidth / innerHeight;
      if (this.heatHaze && P.mesh) {
        P.mesh.body.updateMatrixWorld(); cam.updateMatrixWorld();
        const ex = new THREE.Vector3(-2.45, 0.62, 0).applyMatrix4(P.mesh.body.matrixWorld), dist = ex.distanceTo(cam.position); ex.project(cam);
        const on = ex.z < 1 && Math.abs(ex.x) < 1.2 && Math.abs(ex.y) < 1.2;
        U.heatPos.value.set(ex.x * 0.5 + 0.5, ex.y * 0.5 + 0.5); U.heatR.value = on ? clamp(0.9 / dist, 0.01, 0.12) * (P.rpm > 6000 ? 1 : 0.6) : 0;
      } else U.heatR.value = 0;
    }
    // sun follows the player for crisp shadows
    this.sun.target.position.copy(base).addScaledVector(fwd, 25);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 200);
    this.sky.position.copy(cam.position);
    this.realismFrame(P, cam); this.marshalFrame(S.race); this.cockpitFill(P, mode === 'cockpit' && !(S.orbit && S.orbit.on));
    // mirrors
    if (S.mirror && (mode === 'cockpit' || mode === 'tcam')) {
      // each glass looks back and slightly outward from where it sits; a mirror updates every other frame, the two sides
      // in turn (each about 15 times a second at 60 fps)
      S.mirror.f = (S.mirror.f || 0) + 1;
    }
    if (S.mirror && (mode === 'cockpit' || mode === 'tcam') && S.mirror.f % 2 === 0) {
      const sd = S.mirror.sides[S.mirror.n++ % 2], mc = sd.cam;
      sd.glass.getWorldPosition(mc.position);
      const back = fwd.clone().negate(), side = new THREE.Vector3(-fwd.z, 0, fwd.x).multiplyScalar(sd.side); // car-right is +z in the body
      mc.lookAt(mc.position.clone().add(back.multiplyScalar(10)).addScaledVector(side, 1.6).add(new THREE.Vector3(0, -0.35, 0)));
      P.mesh.grp.visible = false;
      const crowd = Crowd.meshes ? Crowd.meshes() : []; crowd.forEach((m) => (m.visible = false));
      const SM = this.renderer.shadowMap; SM.autoUpdate = false; try { this.renderer.setRenderTarget(sd.rt); this.renderer.render(this.scene, mc); } finally { SM.autoUpdate = true; this.renderer.setRenderTarget(null); P.mesh.grp.visible = true; crowd.forEach((m) => (m.visible = true)); }
    }
    // steering wheel display at 20 Hz
    // wheel LEDs and rotaries follow the car every frame; the screen redraws at 20 Hz
    {
      const Wl = S.wheel, fr = clamp((P.rpm - 9500) / (P.p.redline - 9500), 0, 1), lit = Math.round(fr * 15), flash = P.rpm > P.p.redline - 150 && performance.now() % 160 < 80;
      Wl.leds.forEach((m, k) => (m.emissiveIntensity = flash ? (k >= 10 ? 4 : 0) : k < lit ? 3.5 : 0));
      Wl.flags.forEach((m) => (m.emissiveIntensity = P.overtakeOn && P.overtakeAvail ? 3 : P.overtakeAvail ? 1 : 0));
      Wl.rotaries[0].rotation.z = -(P.ersMode - 1) * 0.6; Wl.rotaries[2].rotation.z = -(P.bias - 0.56) * 12;
      Wl.t += dt; if ((mode === 'cockpit' || mode === 'tcam') && Wl.t > 0.05) { Wl.t = 0; drawWheelDisplay(Wl, P, race); } // only where the screen can be seen (a 512 x 256 picture uploaded 20 times a second)
    }
    // audio: player + the closest other car
    let other = null, best = 60;
    for (const c of race.cars) { if (c === P) continue; const d = Math.hypot(c.x - P.x, c.y - P.y); if (d < best) { best = d; other = c; } }
    const st = { rain: race.env.rain, player: P, inCockpit: mode === 'cockpit', crowd: Crowd.noise(race, P) };
    if (other) {
      const rx = other.x - P.x, ry = other.y - P.y, side = -(rx * -Math.sin(P.h) + ry * Math.cos(P.h)) / (best + 1);
      // closing speed along the line between the cars (for the Doppler pitch shift)
      const pv = [P.vx * Math.cos(P.h) - (P.vy || 0) * Math.sin(P.h), P.vx * Math.sin(P.h) + (P.vy || 0) * Math.cos(P.h)], ov = [other.vx * Math.cos(other.h) - (other.vy || 0) * Math.sin(other.h), other.vx * Math.sin(other.h) + (other.vy || 0) * Math.cos(other.h)];
      const closing = ((pv[0] - ov[0]) * rx + (pv[1] - ov[1]) * ry) / (best + 0.01);
      st.other = { car: other, gain: 0.5 * (1 - best / 60), pan: clamp(side, -1, 1), closing, dist: best };
    }
    this.audio.update(dt, st);
    if (this.touchOn) {
      // no on-screen wheel graphic: the real wheel shows in the cockpit; the same area still steers
      const ts = $('#t-steer'); if (ts && !ts.classList.contains('ghost')) ts.classList.add('ghost');
    }
    MouseWheel.draw(P);
    if (this.touchOn && this.input.drawTouchWheel) this.input.drawTouchWheel(this.input.state.steer || 0, P.reverse ? 'R' : P.gear, clamp((P.rpm - 9500) / (P.p.redline - 9500), 0, 1));
    if (this.touchOn && this.input.buzz) { if (P.impact > 3) this.input.buzz(60); else if (P.kerbHit && Math.random() < 0.08) this.input.buzz(6); }
    const hit = P.impactPeak || 0; P.impactPeak = 0; // the hardest hit since the last frame (physics runs several steps a frame)
    if (hit > 3) { if (hit > 12) this.audio.crash(hit); else this.audio.thud(hit); Hud.rumble(1, hit > 12 ? 1 : 0.8, hit > 12 ? 300 : 150); }
    else if (P.kerbHit) Hud.rumble(0.25, 0.5, 60);
    else if (P.lockF || P.lockR) Hud.rumble(0.12, 0.45, 60); // lock-up: a fast buzz
    else if (P.spin) Hud.rumble(0.3, 0.15, 70); // wheelspin: a deeper shudder
    else if (P.rpm > P.p.redline - 80 && P.throttle > 0.8) Hud.rumble(0, 0.18, 40); // the rev limiter ticking
  },
};

// iPhone: web audio is muted by the silent switch unless the page asks for media playback. iOS 17+ has
// navigator.audioSession; older iOS switches category when an <audio> element plays, so a silent loop is started.
// the screen stays on while racing or while a controller is connected (with a controller nobody touches the screen, and
// the phone would lock itself mid-race). Chrome, Safari 16.4+, and Home Screen apps from iOS 18.4
const Awake = {
  lock: null, busy: false, failT: -1e9,
  sync() {
    const want = !!App.session || App.input.pads().length > 0;
    if (!want) { if (this.lock) { this.lock.release().catch(() => {}); this.lock = null; } return; }
    if (this.lock || this.busy || document.hidden || !navigator.wakeLock || performance.now() - this.failT < 10000) return;
    this.busy = true;
    navigator.wakeLock.request('screen').then((l) => { this.lock = l; l.addEventListener('release', () => { if (this.lock === l) this.lock = null; }); })
      .catch(() => { this.failT = performance.now(); }).finally(() => { this.busy = false; });
  },
};
const applyAudioSession = () => {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* not supported */ }
  if (!/iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) || !('ontouchend' in document)) return;
  if (!window.__silentAudio) {
    const a = new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA='); a.loop = true; a.setAttribute('playsinline', ''); a.volume = 0.01;
    window.__silentAudio = a;
  }
  window.__silentAudio.play().catch(() => {});
};
const dx0 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// Low (built-in graphics): the clear-coated physical paint becomes plain standard paint (one shading layer instead of
// two), and only cars cast shadows. Copies are shared, so each material is converted once.
const LITE_MATS = new Map();
function liteMaterials(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.isInstancedMesh && !o.isSkinnedMesh && o.castShadow && !o.userData.car) { let p = o; while (p && !p.userData.car) p = p.parent; if (!p) o.castShadow = false; }
    const conv = (m) => {
      if (!m || !m.isMeshPhysicalMaterial) return m;
      if (!LITE_MATS.has(m.uuid)) {
        const s = new THREE.MeshStandardMaterial();
        for (const k of ['color', 'map', 'normalMap', 'normalScale', 'roughness', 'roughnessMap', 'metalness', 'metalnessMap', 'emissive', 'emissiveMap', 'emissiveIntensity', 'envMap', 'envMapIntensity', 'aoMap', 'transparent', 'opacity', 'side', 'alphaTest', 'vertexColors', 'depthWrite']) if (m[k] !== undefined) s[k] = m[k] && m[k].clone && !m[k].isTexture ? m[k].clone() : m[k];
        s.roughness = Math.max(0.18, m.roughness * 0.85); s.name = m.name; s.onBeforeCompile = m.onBeforeCompile; if (m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) { const k = m.customProgramCacheKey(); s.customProgramCacheKey = () => 'lite-' + k; } LITE_MATS.set(m.uuid, s); // keeps a paint design
      }
      return LITE_MATS.get(m.uuid);
    };
    o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
  });
}
// a distant car's driver and steering wheel (about 170 objects with the driver's skeleton) leave the scene graph, so
// three.js doesn't work out their positions every frame for nothing; they go back when the car comes close
const DETACHED = new Set();
// car parts drawn into the shadow map as their simplified stand-ins (see shadowGeo): bodies, helmets
const SHADOW_SWAP = new Set(); // detached parts: still freed when the scene is cleared
// free a part of the scene: geometry, materials and every picture they use (not just .map: normal, roughness, emissive...
// and a car's own decals) and the drivers' skeleton data. The shared sets (GFX.geo / mats / tex) and cached pictures
// (userData.keep) stay. Without this a phone ran out of graphics memory over a few sessions (about 35 pictures were left
// behind each time)
const TEX_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'bumpMap', 'lightMap', 'clearcoatNormalMap', 'clearcoatMap', 'clearcoatRoughnessMap'];
function disposeTree(root) {
  const keepG = new Set(Object.values(GFX.geo)), keepM = new Set(Object.values(GFX.mats).flatMap((m) => (m.isMaterial ? [m] : Object.values(m))));
  const keepT = new Set(); Object.values(GFX.tex).forEach((t) => { if (t && t.isTexture) keepT.add(t); else if (t && t.albedo) [t.albedo, t.normal, t.rough].forEach((x) => x && keepT.add(x)); });
  root.traverse((o) => {
    if (o.geometry && !keepG.has(o.geometry)) o.geometry.dispose();
    if (o.isSkinnedMesh && o.skeleton) o.skeleton.dispose();
    if (o.isLight && o.shadow && o.shadow.map) o.shadow.dispose(); // the sun's shadow map render target
    if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
      if (keepM.has(m)) return;
      for (const k of TEX_SLOTS) { const t = m[k]; if (t && t.isTexture && !keepT.has(t) && !t.userData.keep) t.dispose(); }
      for (const t of m.userData.ownTex || []) if (t && t.isTexture) t.dispose(); // a cloned material carries JSON copies here, not textures
      m.dispose();
    });
  });
}
function farDetach(m, far) {
  for (const root of [m.avatar && m.avatar.root, m.sw && m.sw.g]) {
    if (!root) continue;
    if (far && root.parent) { root.userData.home = root.parent; root.parent.remove(root); DETACHED.add(root); }
    else if (!far && !root.parent && root.userData.home) { root.userData.home.add(root); DETACHED.delete(root); }
  }
}
// split a car into what is always drawn (body, tyres, rims, ground shadow) and the small detail a distant car can do without
function carDetailLOD(m) {
  if (!m.modelBody) return; // the code-built body is made of many parts that all matter
  const G = GFX.geo, keep = new Set([G.tyreF, G.tyreR, G.rimF, G.rimR, G.blob]);
  m.detail = []; m.shadowed = [];
  const body27 = new Set(m.modelBody.userData.parts || []);
  m.grp.traverse((o) => { if (!(o.isMesh || o.isPoints)) return; if (o.castShadow) m.shadowed.push(o); if (o === m.modelBody || body27.has(o) || keep.has(o.geometry)) return; m.detail.push(o); });
  // detailed shadow casters get a stand-in for the shadow map, made now (every level of detail) so racing never waits on it
  const tris = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3, cell = App.shadowCell || 0.035;
  for (const o of m.shadowed) if (o.isMesh && !o.isSkinnedMesh && !o.isInstancedMesh && !o.morphTargetInfluences && tris(o.geometry) > 1500) { SHADOW_SWAP.add(o); for (const g of o.userData.lod || [o.geometry]) shadowGeo(g, cell); }
}
const _v = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3(), _pole = new THREE.Vector3();
// turn a bone (in world space) so that the point `from` on its chain moves toward `to`
function aimBone(bone, from, to) {
  bone.getWorldPosition(_a); _b.copy(from).sub(_a).normalize(); _c.copy(to).sub(_a).normalize();
  _q1.setFromUnitVectors(_b, _c); bone.getWorldQuaternion(_q2); bone.parent.getWorldQuaternion(_q3);
  bone.quaternion.copy(_q3.invert().multiply(_q1.multiply(_q2))); bone.updateMatrixWorld(true);
}
function updateArms(m) {
  m.body.updateMatrixWorld(true);
  if (m.avatar) {
    // two-bone IK: wrist to just behind each grip, elbow bending down and out
    const down = new THREE.Vector3(0, -1, 0).transformDirection(m.body.matrixWorld);
    for (const a of m.arms) {
      const k = m.avatar.ik[a.sd < 0 ? 0 : 1]; // model's left arm is the car's -z side
      k.up.quaternion.copy(k.rest[0]); k.fore.quaternion.copy(k.rest[1]); k.up.updateMatrixWorld(true);
      const S = k.up.getWorldPosition(new THREE.Vector3()), E0 = k.fore.getWorldPosition(new THREE.Vector3()), H0 = k.hand.getWorldPosition(new THREE.Vector3());
      const la = S.distanceTo(E0), lb = E0.distanceTo(H0);
      a.hand.getWorldPosition(_t); if (!a.hand.userData.wrist) _t.add(_c.set(-0.07, -0.01, 0).transformDirection(m.body.matrixWorld).multiplyScalar(0.07));
      const d = Math.min(S.distanceTo(_t), (la + lb) * 0.995), n = _t.clone().sub(S).normalize(), T = S.clone().addScaledVector(n, d);
      const x = (la * la - lb * lb + d * d) / (2 * d), h = Math.sqrt(Math.max(0, la * la - x * x));
      _pole.copy(down).multiplyScalar(0.25).add(_c.set(0, 0, a.sd).transformDirection(m.body.matrixWorld)); // elbows out to the sides, as in a real cockpit
      _pole.addScaledVector(n, -_pole.dot(n)).normalize();
      const E = S.clone().addScaledVector(n, x).addScaledVector(_pole, h);
      aimBone(k.up, E0, E); aimBone(k.fore, k.hand.getWorldPosition(new THREE.Vector3()), T);
    }
    return;
  }
  for (const a of m.arms) {
    a.hand.getWorldPosition(_v); m.body.worldToLocal(_v);
    const dir = _v.sub(a.elbow), len = dir.length();
    a.fore.position.copy(a.elbow); a.fore.quaternion.setFromUnitVectors(_Y, dir.normalize()); a.fore.scale.set(1, len, 1);
  }
}

function drawWheelDisplay(W2, P, race) {
  const g = W2.ctx, w = 512, h = 256;
  g.fillStyle = '#050607'; g.fillRect(0, 0, w, h);
  // top strip: lap delta bar
  const dl0 = Hud.delta; g.fillStyle = '#15171b'; g.fillRect(16, 10, w - 32, 22);
  if (dl0 !== null) { g.fillStyle = dl0 < 0 ? '#2bd46a' : '#ff4d4d'; const bw = clamp(Math.abs(dl0) / 1.5, 0, 1) * (w / 2 - 16); g.fillRect(dl0 < 0 ? w / 2 : w / 2 - bw, 10, bw, 22); }
  g.fillStyle = '#ffffff'; g.fillRect(w / 2 - 1, 8, 2, 26);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#fff'; g.font = '700 120px "Saira Condensed", Arial Narrow, sans-serif';
  g.fillText(P.reverse ? 'R' : String(P.gear), w / 2, 140);
  g.font = '600 46px "Saira Condensed", Arial Narrow, sans-serif';
  const spd = settings.units === 'mph' ? P.vx * 2.237 : P.vx * 3.6;
  g.fillText(String(Math.max(0, Math.round(spd))), 90, 100);
  g.font = '500 20px "Saira Condensed", Arial Narrow, sans-serif'; g.fillStyle = '#8d96a6';
  g.fillText(settings.units === 'mph' ? 'MPH' : 'KM/H', 90, 132);
  // delta to best
  const dl = Hud.delta;
  g.font = '600 38px "Saira Condensed", Arial Narrow, sans-serif';
  g.fillStyle = dl === null ? '#8d96a6' : dl < 0 ? '#2bd46a' : '#ff4d4d';
  g.fillText(dl === null ? '--.--' : (dl < 0 ? '-' : '+') + Math.abs(dl).toFixed(2), 90, 182);
  // ERS
  g.fillStyle = '#1a1c20'; g.fillRect(372, 70, 110, 22);
  g.fillStyle = P.overtakeOn && P.overtakeAvail ? '#b46bff' : '#ffd21f'; g.fillRect(372, 70, 110 * (P.soc / SOC_MAX), 22);
  g.fillStyle = '#fff'; g.font = '600 24px "Saira Condensed", Arial Narrow, sans-serif';
  g.fillText(ERS_MODES[P.ersMode].name, 427, 116);
  g.fillStyle = P.aeroX ? '#29e05a' : '#8d96a6'; g.fillText(P.aeroX ? 'X-MODE' : 'Z-MODE', 427, 150);
  g.fillStyle = '#fff'; g.fillText(`BB ${(P.bias * 100).toFixed(1)}`, 427, 184);
  // footer
  g.font = '500 22px "Saira Condensed", Arial Narrow, sans-serif'; g.fillStyle = '#c8ced8';
  const pos = race.standings().indexOf(P) + 1;
  g.fillText(`P${pos}   L${Math.max(1, P.lap)}${race.mode === 'race' ? '/' + race.laps : ''}   TC ${['OFF', 'MED', 'FULL'][P.assist.tc]}   T ${P.tempF.toFixed(0)}/${P.tempR.toFixed(0)}°`, w / 2, 232);
  W2.tex.needsUpdate = true;
}

// ---- skid marks: dark rubber streaks where tyres lock or spin, recycled oldest-first ----------------
class Skids {
  constructor(root) {
    this.N = 2400; this.k = 0; this.last = new Map();
    const c = document.createElement('canvas'); c.width = 8; c.height = 32; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 32);
    // an alpha map is read from brightness: white = solid mark, black = clear
    gr.addColorStop(0, '#000'); gr.addColorStop(0.25, '#fff'); gr.addColorStop(0.75, '#fff'); gr.addColorStop(1, '#000'); g.fillStyle = gr; g.fillRect(0, 0, 8, 32);
    const tex = new THREE.CanvasTexture(c);
    const mat = new THREE.MeshBasicMaterial({ color: 0x0b0b0b, alphaMap: tex, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -24 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 0.3).rotateX(-Math.PI / 2), mat, this.N);
    this.mesh.frustumCulled = false; this.mesh.count = 0; this.mesh.visible = false; root.add(this.mesh); // drawn once there is a mark
    this.m4 = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.up = new THREE.Vector3(0, 1, 0); this.p = new THREE.Vector3(); this.s = new THREE.Vector3();
  }
  add(x0, y0, x1, y1) {
    const len = Math.hypot(x1 - x0, y1 - y0); if (len < 0.05) return;
    this.q.setFromAxisAngle(this.up, Math.atan2(y1 - y0, x1 - x0));
    this.m4.compose(this.p.set((x0 + x1) / 2, 0.012, -(y0 + y1) / 2), this.q, this.s.set(len + 0.05, 1, 1));
    this.mesh.setMatrixAt(this.k, this.m4); this.k = (this.k + 1) % this.N; this.mesh.count = Math.max(this.mesh.count, this.k || this.N); this.mesh.visible = true;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
  update(c) {
    const slide = (c.lockF || c.lockR || c.spin || Math.abs(c.slipR || 0) > 0.18) && Math.hypot(c.vx, c.vy || 0) > 4 && (c.surface === 'tarmac' || c.surface === 'kerb');
    if (!slide) { this.last.delete(c); return; }
    const ch = Math.cos(c.h), sh = Math.sin(c.h), axle = c.lockF && !c.lockR ? 1.98 : -1.62;
    const pts = [0.8, -0.8].map((s) => [c.x + ch * axle - sh * s, c.y + sh * axle + ch * s]);
    const prev = this.last.get(c);
    if (prev && (prev[0][0] - pts[0][0]) ** 2 + (prev[0][1] - pts[0][1]) ** 2 > 0.6 ** 2) { for (let k = 0; k < 2; k++) this.add(prev[k][0], prev[k][1], pts[k][0], pts[k][1]); this.last.set(c, pts); }
    else if (!prev) this.last.set(c, pts);
  }
}
// ---- particles: sparks from the skid blocks, dust, rain spray, smoke from a failing power unit --------------
class Particles {
  constructor(scene) {
    this.scene = scene;
    this.sets = {};
    const mk = (name, n, tex, size, blending, color) => {
      const geo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * 3).fill(0), vel = new Float32Array(n * 3), life = new Float32Array(n), gnd = new Float32Array(n);
      pos.fill(-9999);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.PointsMaterial({ size, map: tex, transparent: true, depthWrite: false, blending, color, sizeAttenuation: true });
      const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; scene.add(pts);
      this.sets[name] = { pts, pos, vel, life, gnd, n, next: 0, drag: name === 'spark' ? 0.4 : 2.5, grav: name === 'spark' ? -9 : 0.6, max: name === 'spark' ? 0.35 : 1.4 };
    };
    this.ready = (tex) => {
      mk('spark', 600, tex.spark, 0.12, THREE.AdditiveBlending, 0xffffff);
      mk('smoke', 300, tex.smoke, 2.2, THREE.NormalBlending, 0xdddddd);
      mk('dust', 300, tex.smoke, 2.6, THREE.NormalBlending, 0xb59a72);
      mk('spray', 1800, tex.smoke, 3.4, THREE.NormalBlending, 0xb4bac2); this.sets.spray.pts.material.opacity = 0.32;
    };
    if (GFX.tex) this.ready(GFX.tex);
  }
  spawn(name, x, y, z, vx, vy, vz, g = 0) {
    const s = this.sets[name]; if (!s) return;
    const i = s.next; s.next = (s.next + 1) % s.n; s.gnd[i] = g; // g: the ground's height where it starts (hills)
    s.pos[i * 3] = x; s.pos[i * 3 + 1] = y; s.pos[i * 3 + 2] = z; s.vel[i * 3] = vx; s.vel[i * 3 + 1] = vy; s.vel[i * 3 + 2] = vz; s.life[i] = s.max * (0.6 + Math.random() * 0.4);
  }
  emitFor(c, dt) {
    if (!this.sets.spark) { if (GFX.tex) this.ready(GFX.tex); else return; }
    const z0 = c.z || 0, spawn0 = this.spawn.bind(this), sp = { spawn: (k, x, y, z, a, b, d) => spawn0(k, x, y + z0, z, a, b, d, z0) }; // heights on the hills
    const ch = Math.cos(c.h), sh = Math.sin(c.h), wx = c.vx * ch - c.vy * sh, wy = c.vx * sh + c.vy * ch;
    const kmh = c.vx * 3.6;
    // rain spray thrown up behind the rear tyres
    const wet = c.env ? c.env.wet : 0;
    if (wet > 0.15 && kmh > 40) { const n = Math.min(5, Math.floor(wet * kmh * dt * 0.9 + Math.random() * 0.8)); for (let k = 0; k < n; k++) { const sd = Math.random() < 0.5 ? 0.75 : -0.75; sp.spawn('spray', c.x - ch * 2.2 - sh * sd, 0.35 + Math.random() * 0.3, -(c.y - sh * 2.2 + ch * sd), wx * 0.35 + (Math.random() - 0.5) * 3, 1.2 + Math.random() * 1.5, -wy * 0.35 + (Math.random() - 0.5) * 3); } }
    // titanium skid blocks: sparks at high speed, more over kerbs and when braking hard
    const rate = (kmh > 250 ? (kmh - 250) * 0.9 + (c.brake > 0.5 ? 30 : 0) : 0) + (c.kerbHit && kmh > 160 ? 70 : 0) + (c.loadK > 1.45 && kmh > 140 ? (c.loadK - 1.35) * 260 : 0); // compressions squash the floor onto the road
    let n = rate * dt; while (n > 0) {
      if (Math.random() < n) {
        const off = -0.6 - Math.random() * 1.2, lat = (Math.random() - 0.5) * 1.2;
        const x = c.x + ch * off - sh * lat, y = c.y + sh * off + ch * lat;
        sp.spawn('spark', x, 0.03, -y, wx * 0.75 + (Math.random() - 0.5) * 6, 1 + Math.random() * 3, -(wy * 0.75 + (Math.random() - 0.5) * 6));
      }
      n -= 1;
    }
    // (no tyre smoke from slides, lock-ups or wheelspin: it was more distracting than useful)
    if ((c.surface === 'gravel' || c.surface === 'grass') && c.speed > 5 && Math.random() < dt * 30)
      sp.spawn('dust', c.x - ch * 1.8, 0.4, -(c.y - sh * 1.8), wx * 0.3 + (Math.random() - 0.5) * 3, 1.2, -wy * 0.3);
  }
  update(dt) {
    for (const k in this.sets) {
      const s = this.sets[k];
      for (let i = 0; i < s.n; i++) {
        if (s.life[i] <= 0) continue;
        s.life[i] -= dt;
        if (s.life[i] <= 0) { s.pos[i * 3 + 1] = -9999; continue; }
        const f = Math.exp(-s.drag * dt);
        s.vel[i * 3] *= f; s.vel[i * 3 + 2] *= f; s.vel[i * 3 + 1] = s.vel[i * 3 + 1] * f + s.grav * dt;
        s.pos[i * 3] += s.vel[i * 3] * dt; s.pos[i * 3 + 1] = Math.max(s.gnd[i] + 0.02, s.pos[i * 3 + 1] + s.vel[i * 3 + 1] * dt); s.pos[i * 3 + 2] += s.vel[i * 3 + 2] * dt;
      }
      s.pts.geometry.attributes.position.needsUpdate = true;
    }
  }
}

// ---- hills: put a car (or anything car-shaped) on the road: height, nose up or down with the slope, leaning with
// the banking. i: its nearest track sample when known
function poseOnRoad(grp, T, x, y, h, i) {
  if (!T || !T.hasElev) { grp.position.set(x, 0, -y); grp.rotation.set(0, h, 0); return; }
  if (i == null || i < 0) i = trackDistance(T, x, y, -1, 0, 2).i;
  if (i < 0) { grp.position.set(x, 0, -y); grp.rotation.set(0, h, 0); return; }
  const R = roadAt(T, x, y, i), ch = Math.cos(h), sh = Math.sin(h);
  grp.rotation.order = 'YZX'; grp.position.set(x, R.z, -y);
  grp.rotation.set(Math.atan(-R.gx * sh + R.gy * ch), h, Math.atan(R.gx * ch + R.gy * sh)); // x: lean (left side up +), z: pitch (nose up +)
}
// the ground's height anywhere: the road near the track, the terrain further out
function groundUnder(T, x, y) {
  if (!T || !T.hasElev) return 0;
  const q = trackDistance(T, x, y, -1, 0, 1);
  if (q.i >= 0 && q.d < Math.max(T.wallL[q.i], T.wallR[q.i])) return roadAt(T, x, y, q.i).z;
  return GFX.groundAt ? GFX.groundAt(x, y) : 0;
}

// ---- HUD --------------------------------------------------------------------
// HUD writes: each element is looked up once, and only written when what it shows changes (every write makes the
// browser redo style and layout work, which costs on a phone even when the text is the same)
const HUD_EL = new Map();
function hudEl(sel) { let e = HUD_EL.get(sel); if (!e || !e.isConnected) { e = document.querySelector(sel); HUD_EL.set(sel, e); } return e; }
function setText(e, v) { v = String(v); if (e.textContent !== v) e.textContent = v; }
function hudText(sel, v) { const e = hudEl(sel); if (!e) return; v = String(v); if (e.textContent !== v) e.textContent = v; }
function hudHidden(sel, v) { const e = hudEl(sel); if (e && e.hidden !== !!v) e.hidden = !!v; }
function hudHTML(sel, v) { const e = hudEl(sel); if (e && e._hudHTML !== v) { e._hudHTML = v; e.innerHTML = v; } }
function hudSet(sel, key, v) { const e = hudEl(sel); if (e && e[key] !== v) e[key] = v; }
function hudStyle(sel, prop, v) { const e = hudEl(sel); if (!e) return; const m = e._hudSt || (e._hudSt = {}); if (m[prop] !== v) { m[prop] = v; e.style[prop] = v; } }
const Hud = {
  delta: null, lastFlash: 0,
  // the damage diagram: a top view of the car, each part green / yellow / red (a flat tyre blinks); hidden while the car is fine
  damage(P) {
    const el = $('#h-dmg'), D = P.dmg; if (!el || !D) return;
    const lvl = P.damageMode === 'off' ? 0 : P.damageLevel(), show = lvl > 0.04;
    if (el.hidden === show) el.hidden = !show;
    if (!show) { this.dmgKey = ''; return; }
    const col = (h) => (h > 0.8 ? '#2bd46a' : h > 0.4 ? '#ffc21f' : '#ff4d4d'), blink = performance.now() % 600 < 300;
    const parts = { fwL: D.fwL, fwR: D.fwR, rw: D.rw, floor: D.floor, pu: D.pu };
    const key = Object.values(parts).map((v) => v.toFixed(2)).join() + D.sus.join() + D.tyre.map((v) => v.toFixed(1)).join() + (blink ? 1 : 0);
    if (key === this.dmgKey) return; this.dmgKey = key;
    for (const k in parts) el.querySelector(`[data-p=${k}]`).setAttribute('fill', col(parts[k]));
    for (let i = 0; i < 4; i++) { const h = Math.min(D.sus[i], D.tyre[i] < 0.95 ? 0.3 : 1), t = el.querySelector(`[data-p=w${i}]`); t.setAttribute('fill', D.punct[i] && blink ? '#ffffff' : col(h)); }
  },
  // how many rows fit between the top of the tower and whatever sits below it on this screen
  towerCap() {
    const wrap = $('#tower-wrap'); if (!wrap || wrap.hidden) return 99;
    const wr = wrap.getBoundingClientRect(), head = wrap.querySelector('.tw-head'), row = this.rows && this.rows.find((r) => r.style.display !== 'none');
    const headH = head ? head.offsetHeight : 20, rowH = (row && row.offsetHeight) || 18;
    let bottom = innerHeight - 8;
    for (const el of document.querySelectorAll('#dash, #minimap, #mw-rot, #t-steer button, #t-wheel, #t-brk, #t-thr, .t-shift button, #h-dmg')) {
      if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
      const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.top <= wr.top + headH) continue;
      if (r.right < wr.left || r.left > wr.left + wr.width) continue; // not under the tower
      bottom = Math.min(bottom, r.top - 8);
    }
    return Math.max(2, Math.floor((bottom - wr.top - headH - rowH * 0.5) / rowH)); // half a row for the divider
  },
  show(race) {
    $('#hud').hidden = false;
    const tower = $('#tower'); tower.innerHTML = '';
    this.rows = race.cars.map(() => { const r = document.createElement('div'); r.className = 'trow'; r.innerHTML = '<span class="tp"></span><span class="tc"></span><span class="td"></span><span class="tg"></span>'; tower.appendChild(r); return r; });
    this.tdiv = document.createElement('div'); this.tdiv.className = 'tdiv'; this.towerOpenUntil = 0; this.towerCapN = 0; this.towerCapAt = 0;
    $('#tower-wrap').hidden = race.mode !== 'race';
    if (!this.towerWired) {
      // tap or click the tower (or press T) for the full order; it folds back after 8 seconds
      this.towerWired = true;
      const toggle = () => { this.towerOpenUntil = performance.now() < this.towerOpenUntil ? 0 : performance.now() + 8000; };
      $('#tower-wrap').addEventListener('click', toggle);
      addEventListener('keydown', (e) => { if (e.code === 'KeyT' && !e.repeat && App.session && !App.paused && !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) toggle(); });
      addEventListener('resize', () => { this.towerCapAt = 0; });
    }
    $('#lightsbar').hidden = race.mode !== 'race';
    this.t = 0; this.delta = null; this.refLap = null; this.curLap = []; this.lastLapT = -1;
    $('#h-best').textContent = '--:--.---'; $('#h-last').textContent = '--:--.---';
    $$('.sec').forEach((s) => (s.className = 'sec'));
    const ttBest = race.mode === 'trial' ? store.get('tt.' + race.track.spec.id, null) : race.mode === 'practice' ? store.get('pr.' + race.track.spec.id, null) : null;
    $('#h-pb-wrap').hidden = !ttBest; if (ttBest) $('#h-pb').textContent = fmtTime(ttBest.time) + ((ttBest.layout || 1) !== race.track.layout ? ' (old layout)' : '');
    $('#h-track').textContent = race.track.spec.name;
  },
  hide() { $('#hud').hidden = true; },
  buildMap(T) {
    const c = document.createElement('canvas'); const S = 220; c.width = c.height = S * 2;
    const g = c.getContext('2d'); const b = T.bounds, sc = (S * 2 - 40) / Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const ox = (S * 2 - (b.maxX - b.minX) * sc) / 2, oy = (S * 2 - (b.maxY - b.minY) * sc) / 2;
    this.mapTf = (x, y) => [(x - b.minX) * sc + ox, S * 2 - ((y - b.minY) * sc + oy)];
    g.lineJoin = 'round'; g.lineCap = 'round';
    const path = () => { g.beginPath(); for (let i = 0; i <= T.n; i += 2) { const [x, y] = this.mapTf(T.px[i % T.n], T.py[i % T.n]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath(); };
    g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 12; path(); g.stroke();
    g.strokeStyle = '#d9dee6'; g.lineWidth = 5; path(); g.stroke();
    // aero zones
    g.strokeStyle = '#2bd46a'; g.lineWidth = 5;
    for (let i = 0; i < T.n; i++) if (T.aeroZone[i] && T.aeroZone[(i + 1) % T.n]) { const [x1, y1] = this.mapTf(T.px[i], T.py[i]); const [x2, y2] = this.mapTf(T.px[(i + 1) % T.n], T.py[(i + 1) % T.n]); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
    const [sx, sy] = this.mapTf(T.px[0], T.py[0]); g.fillStyle = '#ffd21f'; g.fillRect(sx - 6, sy - 6, 12, 12);
    this.mapBase = c;
  },
  update(dt, S, inp) {
    const race = S.race, P = race.player;
    // minimap every frame
    const mc = hudEl('#minimap'), g = mc.getContext('2d');
    g.clearRect(0, 0, mc.width, mc.height); g.drawImage(this.mapBase, 0, 0, mc.width, mc.height);
    const k = mc.width / this.mapBase.width;
    for (const c of race.cars) {
      const [x, y] = this.mapTf(c.x, c.y);
      g.fillStyle = c.team.c1; g.strokeStyle = c === P ? '#fff' : '#000'; g.lineWidth = c === P ? 3 : 1.5;
      g.beginPath(); g.arc(x * k, y * k, c === P ? 7 : 5, 0, 7); g.fill(); g.stroke();
    }
    // lap timing + delta
    const lapT = P.lap >= 1 ? race.time - P.lapStart : 0;
    if (P.lap >= 1) {
      const pos = P.dist - (P.lap - 1) * race.track.length;
      if (this.lastLapT !== P.lap) { this.lastLapT = P.lap; this.curLap = []; }
      const bucket = Math.floor(pos / 25);
      if (bucket >= 0 && this.curLap[bucket] === undefined) this.curLap[bucket] = lapT;
      this.delta = this.refLap && this.refLap[bucket] !== undefined && this.curLap[bucket] !== undefined ? this.curLap[bucket] - this.refLap[bucket] : null;
    }
    this.t += dt; if (this.t < 0.08) return; this.t = 0;
    const kmh = Math.max(0, P.vx * 3.6);
    hudText('#h-speed', Math.round(settings.units === 'mph' ? kmh / 1.609 : kmh));
    hudText('#h-unit', settings.units === 'mph' ? 'mph' : 'km/h');
    hudText('#h-gear', P.reverse ? 'R' : P.gear);
    hudStyle('#h-rpm', 'transform', `scaleX(${clamp((P.rpm - 4000) / (P.p.redline - 4000), 0, 1).toFixed(2)})`); // in 1 % steps: written only when it visibly moves
    hudEl('#h-rpm').classList.toggle('shift', P.rpm > P.p.redline - 400);
    hudStyle('#h-ers', 'transform', `scaleX(${(P.soc / SOC_MAX).toFixed(2)})`);
    hudEl('#h-ers').classList.toggle('ot', P.overtakeOn && P.overtakeAvail);
    hudText('#h-ersmode', ERS_MODES[P.ersMode].name);
    hudText('#h-bias', (P.bias * 100).toFixed(1) + '%');
    hudText('#h-aero', P.aeroX ? 'X-mode' : 'Z-mode'); hudEl('#h-aero').classList.toggle('on', P.aeroX);
    hudEl('#h-aero').classList.toggle('avail', !P.aeroX && race.track.aeroZone[P.idx] === 1);
    hudHidden('#h-ot', !P.overtakeAvail); hudEl('#h-ot').classList.toggle('on', P.overtakeOn);
    hudText('#h-tc', ['Off', 'Med', 'Full'][P.assist.tc]); hudText('#h-abs', P.assist.abs ? 'On' : 'Off');
    hudHidden('#h-fuelw', !race.fuelStart); if (race.fuelStart) hudText('#h-fuel', Math.round(P.fuel) + ' kg'); // races only: practice and qualifying run light
    const tcol = (t) => (t < 80 ? '#4aa3ff' : t > 118 ? '#ff4d4d' : '#2bd46a');
    hudStyle('#h-tf', 'background', tcol(P.tempF)); hudStyle('#h-tr', 'background', tcol(P.tempR));
    hudText('#h-tft', P.tempF.toFixed(0) + '°'); hudText('#h-trt', P.tempR.toFixed(0) + '°');
    hudHTML('#h-wear', `${COMPOUNDS[P.compound].name} ${Math.round((1 - P.wear) * 100)}%${P.pitReq ? `<span class="h-box">BOX → ${COMPOUNDS[P.pitReq].name}</span>` : ''}${S.race.env.wet > 0.05 ? `<span class="h-box wet">Track ${Math.round(S.race.env.wet * 100)}% wet</span>` : ''}`); hudStyle('#h-wear', 'color', COMPOUNDS[P.compound].color);
    hudHidden('#h-wing', true); Hud.damage(P);
    hudHidden('#h-ba', !P.assisting); hudHidden('#h-pitlane', !P.pit); hudHidden('#h-boxreq', !P.pitReq || !!P.pit);
    if (P.pitReq && !P.pit) hudText('#h-boxreq', `BOX THIS LAP · ${this.touchOn ? 'PIT' : 'M / PIT'} to cancel`);
    { const r = S.race, el = hudEl('#h-vsc'); el.hidden = !r.vsc && !r.sc;
      if (r.vsc) el.textContent = `VSC ≤ ${Math.round(r.vscCap(P) * (settings.units === 'mph' ? 2.237 : 3.6))}`;
      else if (r.sc) { const k = r.sc.order.indexOf(P), ahead = k <= 0 ? r.sc : r.sc.order[k - 1], gap = ahead.dist - P.dist; el.textContent = `SAFETY CAR · ${k <= 0 ? 'SC' : ahead.driver.abbr || ahead.driver.code} ${Math.max(0, Math.round(gap))} m`; } }
    hudText('#h-lap', race.mode === 'race' ? `${clamp(P.lap, 1, race.laps)}/${race.laps}` : race.mode === 'practice' ? `${Math.max(1, P.lap)} · ∞` : String(Math.max(1, P.lap)));
    hudText('#h-time', P.lap >= 1 ? fmtTime(lapT) : race.mode !== 'race' ? 'Out lap' : race.phase === 'formation' ? 'Formation' : race.phase === 'green' && race.greenT > 0 ? fmtTime(race.greenT) : '0:00.000'); // the race clock runs from lights out
    hudEl('#h-time').classList.toggle('invalid', race.mode !== 'race' && !P.lapValid && P.lap >= 1);
    hudText('#h-delta', this.delta === null ? '' : (this.delta < 0 ? '-' : '+') + Math.abs(this.delta).toFixed(2));
    hudSet('#h-delta', 'className', this.delta === null ? '' : this.delta < 0 ? 'good' : 'bad');
    hudText('#h-pos', race.mode === 'race' ? `P${race.standings().indexOf(P) + 1}` : Weekend.hudLabel(race) || (race.quali ? 'Qualifying' : race.mode === 'practice' ? 'Practice' : 'Time trial'));
    // sectors in progress
    const secs = $$('.sec');
    secs.forEach((el, i) => {
      const t = P.sectorTimes[i];
      if (!isNaN(t)) { el.className = 'sec ' + (t <= race.bestSectors[i] + 1e-6 ? 'purple' : t <= (this.pbSec ? this.pbSec[i] : Infinity) ? 'green' : 'yellow'); }
      else if (i === P.sector) el.className = 'sec live';
      else if (P.sector < i) el.className = 'sec';
    });
    // start lights overlay
    const lb = hudEl('#lightsbar');
    const form = race.phase === 'formation' && !Replay.on;
    document.body.classList.toggle('starting', race.mode === 'race' && !form && (race.phase !== 'green' || race.greenT < 1.5) && !Replay.on);
    document.body.classList.toggle('formation', form);
    { const fb = hudEl('#formbar'); fb.hidden = !form;
      if (form) {
        const F = race.form, rem = race.formRem(P), left = race.cars.filter((c) => !c.dnf && !c.formIn).length, dU = settings.units === 'mph' ? rem / 1609.34 : rem / 1000;
        hudText('#fb-info', P.formIn ? `In your slot · ${left} car${left === 1 ? '' : 's'} to come` : F.guide && !F.auto ? `Lining up · P${P.gridPos}` : `Grid slot P${P.gridPos} · ${rem > 950 ? dU.toFixed(1) + (settings.units === 'mph' ? ' mi' : ' km') : Math.max(0, Math.round(rem)) + ' m'}`);
        if (S.gridTag) S.gridTag.visible = !P.formIn && rem < 450 && rem > 12; // the marker over your box, down the last straight
        hudHidden('#fb-warn', !F.passed); if (F.passed) hudText('#fb-warn', `Let ${F.passed.driver.abbr || F.passed.driver.code} back past`);
      } }
    if (race.mode === 'race' && race.phase !== 'green' && !form) { lb.hidden = false; $$('.lamp', lb).forEach((l, i) => l.classList.toggle('on', race.lightsOn > i)); }
    else if (race.greenT > 1.5 || form) lb.hidden = true; else $$('.lamp', lb).forEach((l) => l.classList.remove('on'));
    // timing tower
    if (race.mode === 'race') {
      const st = race.standings(), leader = st[0], N = st.length, me = st.indexOf(P);
      // which rows to show: everything when it fits (or when opened); otherwise the top three, a divider and the cars
      // round you. The space is measured, so the tower never runs into the car panel, the minimap or the phone's buttons
      const now = performance.now(); if (now > this.towerCapAt) { this.towerCapAt = now + 1000; this.towerCapN = this.towerCap(); }
      const cap = this.towerCapN, lastLap = race.lapsLeft(P) <= 1 && race.phase === 'green';
      const open = now < this.towerOpenUntil || (lastLap && cap >= N);
      const show = new Uint8Array(N); let divAt = -1;
      if (open || N <= Math.min(cap, 8)) show.fill(1);
      else {
        const k = Math.max(3, Math.min(cap, 8)), top = k >= 6 ? 3 : 1, w = k - top;
        if (me < k) for (let i = 0; i < k; i++) show[i] = 1;
        else { for (let i = 0; i < top; i++) show[i] = 1; const a0 = Math.max(top, Math.min(N - w, me - ((w - 1) >> 1))); for (let i = a0; i < a0 + w; i++) show[i] = 1; divAt = a0; }
      }
      hudEl('#tower-wrap').classList.toggle('open', open && N > cap); hudEl('#tower-wrap').classList.toggle('folded', !open && N > Math.min(cap, 8));
      if (divAt > 0) { if (this.tdiv.nextSibling !== this.rows[divAt]) this.rows[divAt].before(this.tdiv); } else if (this.tdiv.parentNode) this.tdiv.remove();
      st.forEach((c, i) => {
        // (written only when something changed: rewriting 20 rows every frame made the page lay the tower out again each time)
        const r = this.rows[i]; r.classList.toggle('me', c === P); const disp = show[i] ? '' : 'none'; if (r.style.display !== disp) r.style.display = disp;
        r.classList.toggle('pit', !!c.pit); r.classList.toggle('out', !!c.dnf);
        setText(r.children[0], i + 1);
        if (r.children[1].dataset.c !== c.team.c1) { r.children[1].dataset.c = c.team.c1; r.children[1].style.background = c.team.c1; }
        setText(r.children[2], c.driver.abbr || c.driver.code);
        let gap;
        if (i === 0) gap = c.finished ? 'Finish' : 'Leader';
        else {
          const lapsDown = Math.floor((leader.dist - c.dist) / race.track.length);
          // before the first timing loops (the run from the grid) estimate the gap from distance and speed
          let g = race.gapBetween(leader, c); if (!(g > 0)) g = Math.max(0, leader.dist - c.dist) / Math.max(15, c.vx);
          gap = race.phase !== 'green' ? '' : lapsDown >= 1 && !c.finished ? `+${lapsDown} lap` : fmtGap(g);
        }
        if (c.dnf) gap = 'OUT'; else if (c.pit && !c.finished && i > 0) gap = 'PIT';
        setText(r.children[3], gap);
      });
    }
    // dashboard visibility per camera
    const showDash = settings.hud === 'full' || (settings.hud === 'auto' && S.camMode !== 'cockpit');
    hudEl('#dash').classList.toggle('compact', !showDash);
    hudText('#h-device', MouseWheel.used && settings.mouseSteer !== 'off' ? 'Mouse wheel' : { keyboard: 'Keyboard', gamepad: 'Gamepad', wheel: 'Wheel' }[App.input.lastDevice]);
    // banners expire
    const bn = hudEl('#banner'); if (bn.dataset.until && performance.now() > +bn.dataset.until) { bn.hidden = true; bn.dataset.until = ''; }
    const fl = hudEl('#flash'); if (fl.dataset.until && performance.now() > +fl.dataset.until) { fl.hidden = true; fl.dataset.until = ''; }
  },
  lapDone(e, race) {
    const P = race.player;
    $('#h-last').textContent = fmtTime(e.time) + (e.valid ? '' : ' ✕');
    $('#h-last').className = e.overall ? 'purple' : e.best ? 'green' : '';
    if (isFinite(P.bestLap)) $('#h-best').textContent = fmtTime(P.bestLap);
    if (e.valid && e.time <= P.bestLap + 1e-6) { this.refLap = this.curLap.slice(); this.pbSec = P.lastSectors.slice(); }
    if (race.mode === 'trial' || race.mode === 'race' || race.mode === 'practice') this.banner(`Lap ${fmtTime(e.time)}${e.valid ? (e.overall ? ' · fastest' : e.best ? ' · personal best' : '') : ' · invalid'}`, e.valid ? (e.overall ? 'purple' : e.best ? 'good' : 'info') : 'warn');
  },
  banner(text, kind = 'info') {
    const b = $('#banner'); b.textContent = text; b.className = 'banner ' + kind; b.hidden = false; b.dataset.until = performance.now() + 2600;
  },
  flash(text) { const f = $('#flash'); f.textContent = text; f.hidden = false; f.dataset.until = performance.now() + 1200; },
  rumble(strong, weak, dur) {
    FFB.pulse(strong, weak, dur); // mixed with the continuous road feel (src/ffb.js)
  },
};


// ---- controllers: recognise the pad, name its buttons, vibration, and driving the menus with it ----------
const Pads = {
  kind(p) {
    const id = (p && p.id) || '';
    if (p && p.mapping !== 'standard') return 'wheel';
    if (/xbox|xinput|045e/i.test(id)) return 'xbox';
    if (/playstation|dualshock|dualsense|054c|wireless controller/i.test(id)) return 'ps';
    if (/nintendo|057e|pro controller/i.test(id)) return 'switch';
    return 'generic';
  },
  name(k) { return { xbox: 'Xbox controller', ps: 'PlayStation controller', switch: 'Switch Pro controller', wheel: 'Wheel / custom controller', generic: 'Controller' }[k]; },
  LABELS: {
    xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'Left stick press', 'Right stick press', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Xbox'],
    ps: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'PS'],
    switch: ['B', 'A', 'Y', 'X', 'L', 'R', 'ZL', 'ZR', '−', '+', 'Left stick press', 'Right stick press', 'D-pad up', 'D-pad down', 'D-pad left', 'D-pad right', 'Home'],
  },
  label(b, k) {
    if (!b) return 'Not set';
    if (b.type === 'axis') { if (k !== 'wheel' && k !== 'generic' && b.index <= 3) return `${b.index < 2 ? 'Left' : 'Right'} stick ${b.index % 2 ? (b.full > b.rest ? 'down' : 'up') : (b.full > b.rest ? 'right' : 'left')}`; return `Axis ${b.index} ${b.full > b.rest ? '+' : '−'}`; }
    const L = this.LABELS[k]; return L && L[b.index] ? L[b.index] : `Button ${b.index}`;
  },
  // how strong vibration is: Off / Light / Strong
  strength() { return { off: 0, light: 0.5, strong: 1 }[settings.rumbleLevel || 'strong']; },
  init() {
    // (a browser starts sound only after a touch, click or key: a controller's buttons don't count)
    addEventListener('gamepadconnected', (e) => { const k = this.kind(e.gamepad), mute = !(App.audio.ctx && App.audio.ctx.state === 'running'); this.toast(`${this.name(k)} connected${mute ? ' · tap the screen once for sound' : ''}`); Menu.buildBinds && Menu.buildBinds(); Menu.padStatus && Menu.padStatus(); Awake.sync(); });
    // the highlight on the focused button shows while a controller moves round the menus, and goes with the next touch or click
    addEventListener('pointerdown', () => { document.body.classList.remove('pad-nav'); if (App.padDrive && App.session) App.input.lastDevice = 'touch'; }, true);
    addEventListener('gamepaddisconnected', (e) => { this.toast(`${this.name(this.kind(e.gamepad))} disconnected`); if (App.session && !App.paused && !App.session.online) App.togglePause(true); });
  },
  toast(text) {
    if (App.session) { Hud.flash(text); return; }
    const t = $('#pad-toast'); t.textContent = text; t.hidden = false; clearTimeout(this.tt); this.tt = setTimeout(() => (t.hidden = true), 2600);
  },
  // menus with a controller: D-pad / left stick moves between buttons, A (Cross) presses, B (Circle) goes back, LB/RB change mode
  nav() {
    const p = App.input.pad(); if (!p || p.mapping !== 'standard') return;
    const b = (i) => !!(p.buttons[i] && p.buttons[i].pressed), ax = p.axes;
    const dir = b(12) || ax[1] < -0.6 ? 'up' : b(13) || ax[1] > 0.6 ? 'down' : b(14) || ax[0] < -0.6 ? 'left' : b(15) || ax[0] > 0.6 ? 'right' : null;
    const now = performance.now(), held = (this.held = this.held || {});
    const edge = (k, on, rep = 0) => { const was = held[k]; if (!on) { held[k] = 0; return false; } if (!was) { held[k] = now; return true; } if (rep && now - was > 380) { held[k] = now - 380 + rep; return true; } return false; };
    const scope = this.scope(); if (!scope) return;
    if ((dir || b(0) || b(1) || b(4) || b(5)) && !document.body.classList.contains('pad-nav')) document.body.classList.add('pad-nav');
    if (edge('dir', !!dir, 140)) this.move(scope, dir);
    if (edge('a', b(0))) { const f = document.activeElement; if (f && scope.contains(f) && f.click) f.click(); else this.move(scope, 'down'); }
    if (edge('b', b(1))) this.back();
    if (!App.session && edge('lb', b(4))) this.mode(-1);
    if (!App.session && edge('rb', b(5))) this.mode(1);
  },
  scope() {
    if (!$('#replay').hidden) return $('#rp-bar');
    if (!$('#results').hidden) return $('#results');
    if (App.session && !$('#pause').hidden) return $('#pause');
    if (!$('#menu').hidden) return $('#menu');
    return null;
  },
  visible(scope) { return [...scope.querySelectorAll('button, input[type=range], select, summary')].filter((e) => !e.disabled && e.offsetParent && e.getBoundingClientRect().width > 0 && !e.closest('[hidden]')); },
  move(scope, dir) {
    const list = this.visible(scope); if (!list.length) return;
    const cur = document.activeElement && list.includes(document.activeElement) ? document.activeElement : null;
    if (!cur) { list[0].focus({ preventScroll: false }); return; }
    if (cur.type === 'range' && (dir === 'left' || dir === 'right')) { cur.value = +cur.value + (dir === 'right' ? 1 : -1) * (+cur.step || 1); cur.dispatchEvent(new Event('input', { bubbles: true })); return; }
    const r0 = cur.getBoundingClientRect(), c0 = [r0.left + r0.width / 2, r0.top + r0.height / 2];
    const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
    let best = null, bd = Infinity;
    for (const e of list) {
      if (e === cur) continue; const r = e.getBoundingClientRect(), c = [r.left + r.width / 2, r.top + r.height / 2], d = [c[0] - c0[0], c[1] - c0[1]];
      const along = d[0] * v[0] + d[1] * v[1]; if (along <= 4) continue;
      const across = Math.abs(d[0] * v[1] - d[1] * v[0]), score = along + across * 2.2;
      if (score < bd) { bd = score; best = e; }
    }
    if (best) { best.focus(); best.scrollIntoView({ block: 'nearest' }); }
  },
  back() {
    if (!$('#replay').hidden) { $('#rp-exit').click(); return; }
    if (App.session && !$('#pause').hidden) { if (document.body.classList.contains('race-settings')) Menu.raceSettings(false); else App.togglePause(false); return; }
    if ($('#menu').dataset.drawer) { Menu.drawer(null); return; }
  },
  mode(d) { const ms = $$('.modes button'), k = ms.findIndex((x) => x.dataset.v === settings.mode); ms[(k + d + ms.length) % ms.length].click(); },
  // a line for the pause card: the main controls in this controller's button names
  summary() {
    const p = App.input.pad(); if (!p) return '';
    const k = this.kind(p), m = App.input.binds.map, L = (a) => this.label(m[a], k);
    return `<b>${this.name(k)}:</b> ${L('throttle')} accelerate · ${L('brake')} brake · ${L('steerLeft').replace(/ left$/, '')} steer · ${L('shiftUp')}/${L('shiftDown')} gears · ${L('camera')} camera${m.pit ? ` · ${L('pit')} pit` : ''} · ${L('pause')} pause`;
  },
};

// ---- results ------------------------------------------------------------------
const Results = {
  show(race) {
    const rows = race.results(), P = race.player, winner = rows[0];
    $('#r-high').hidden = race.mode !== 'race' || race.quali;
    if (race.online) { Net.racing = false; $('#r-again').hidden = !Net.host; $('#r-again').textContent = 'Rematch (same room)'; $('#res-wait').hidden = Net.host; }
    else { $('#r-again').hidden = false; $('#res-wait').hidden = true; }
    const body = $('#res-body'); body.innerHTML = '';
    rows.forEach((r, i) => {
      const tr = document.createElement('tr'); if (r.car === P) tr.className = 'me';
      const lapsBehind = winner.laps - r.laps;
      const time = r.car.dnf ? `<span class="dnf" title="${r.car.dnf}">DNF</span>` : i === 0 ? fmtTime(r.total) : r.car.finished && lapsBehind === 0 ? fmtGap(r.total - winner.total) : r.car.finished ? `+${lapsBehind} lap${lapsBehind > 1 ? 's' : ''}` : 'Running';
      const fastest = rows.every((o) => o.best >= r.best) && isFinite(r.best);
      tr.innerHTML = `<td>${i + 1}</td><td><span class="swatch" style="background:${r.car.team.c1}"></span>${r.car.driver.name}</td><td>${r.car.team.name}</td><td class="num">${time}</td><td class="num ${fastest ? 'purple' : ''}">${fmtTime(r.best)}</td><td class="num" title="${(r.car.penalties || []).join(', ')}">${r.penalty ? '+' + r.penalty + 's' + (r.car === P && r.car.penalties ? `<small class="pen-why">${r.car.penalties.join(', ')}</small>` : '') : ''}</td><td class="num">${r.car.gridPos}</td>`;
      body.appendChild(tr);
    });
    const pos = rows.findIndex((r) => r.car === P) + 1;
    $('#res-title').textContent = P.dnf ? `${race.track.spec.name}: retired, ${P.dnf.toLowerCase()}` : `${race.track.spec.name}: you finished P${pos}`; $('#res-extra').innerHTML = race.endedEarly ? '<p class="hint">You retired: the rest of the field is classified where it was heading at its current pace.</p>' : '';
    if (App.cfg && App.cfg.career && App.cfg.sprint && !App.cfg.recorded) {
      App.cfg.recorded = true; Career.recordSprint(race);
      $('#res-title').textContent = `Sprint, ${race.track.spec.name}: P${pos} · ${Career.data.lastSprint.pts} points`;
      $('#r-again').textContent = 'On to the Grand Prix'; $('#r-menu').hidden = true;
      $('#res-extra').innerHTML = Ach.toastHTML(Career.data.lastSprint.ach);
    } else if (App.cfg && App.cfg.career && !App.cfg.recorded) {
      App.cfg.recorded = true;
      const last = Career.recordRace(race);
      $('#res-title').textContent += ` · ${last.pts} points, +${last.earned} development`;
      const ee = race.endedEarly ? $('#res-extra').innerHTML : '';
      { const st = Career.standings().drivers, i = st.findIndex((x) => x.me), ref = i ? st[0] : st[1];
        $('#res-extra').innerHTML = ee + Ach.toastHTML(last.ach) + CareerGoals.resultHTML(last.score) + (last.bill ? `<p class="hint">Repairs: −${last.bill} development points${last.crash ? ', and the team is unhappy about the crash' : ''}.</p>` : '') + `<p class="hint">Championship: P${i + 1}, ${st[i].pts} pts${ref ? `, ${i ? `${ref.pts - st[i].pts} behind ${ref.name}` : `${st[i].pts - ref.pts} ahead of ${ref.name}`}` : ''}.</p>`; }
      $('#r-again').textContent = 'Continue career'; $('#r-menu').hidden = true;
    }
    $('#results').hidden = false;
  },
};


// ---- showroom fireworks: shells rise behind the main grandstand and burst into coloured stars ----
class Fireworks {
  constructor(root, T, stand) {
    this.T = T; this.stand = stand; this.root = root; this.t = 1.2; this.N = 3200;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(this.N * 3); this.col = new Float32Array(this.N * 3); this.vel = new Float32Array(this.N * 3); this.life = new Float32Array(this.N); this.max = new Float32Array(this.N); this.base = new Float32Array(this.N * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.alpha = new Float32Array(this.N); g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    // soft round sparks with their own fade; normal blending keeps the colours rich against a daytime sky
    this.mat = new THREE.ShaderMaterial({
      uniforms: { scale: { value: innerHeight * 0.5 } }, transparent: true, depthWrite: false, toneMapped: false,
      vertexShader: 'attribute float alpha; attribute vec3 color; varying vec3 vC; varying float vA; uniform float scale; void main(){ vC = color; vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = clamp(1.25 * scale / -mv.z, 2.0, 24.0) * (0.6 + 0.4 * alpha); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'varying vec3 vC; varying float vA; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0 || vA <= 0.0) discard; float core = smoothstep(1.0, 0.0, d); vec3 c = mix(vC, vec3(1.0), smoothstep(0.45, 0.0, d) * 0.55); gl_FragColor = vec4(c, vA * core); }',
    });
    this.pts = new THREE.Points(g, this.mat); this.pts.frustumCulled = false; root.add(this.pts);
    this.shells = []; this.next = 0;
    for (let k = 0; k < this.N; k++) this.life[k] = 0;
  }
  // a launch point behind the grandstand (or beside the start line where a circuit has no main stand)
  origin() {
    const T = this.T, n = T.n, st = this.stand;
    const mid = App.previewSpot ?? (st ? st.mid : 0), spread = st ? 70 : 60, lat = st ? st.lat - 4 : T.wallL[0] + 25;
    const i = (mid + Math.round(((Math.random() * 1.6 - 0.3) * spread) / T.ds) + n) % n;
    return W(T.px[i] + T.nx[i] * lat, T.py[i] + T.ny[i] * lat, 0);
  }
  launch() {
    const o = this.origin(), top = (this.stand ? this.stand.top : 10) + 3 + Math.random() * 9;
    this.shells.push({ p: o.setY(this.stand ? this.stand.top * 0.6 : 2), v: new THREE.Vector3((Math.random() - 0.5) * 3, Math.sqrt(2 * 9.8 * top) * 0.92, (Math.random() - 0.5) * 3), fuse: 0 });
  }
  burst(p, audio) {
    const pal = [[1, 0.12, 0.1], [1, 0.78, 0.1], [0.15, 0.55, 1], [0.2, 0.95, 0.35], [0.95, 0.2, 0.85], [1, 1, 1], [1, 0.45, 0.05]];
    const c1 = pal[Math.floor(Math.random() * pal.length)], c2 = Math.random() < 0.4 ? pal[Math.floor(Math.random() * pal.length)] : c1;
    const count = 220 + Math.floor(Math.random() * 160), speed = 13 + Math.random() * 9, ring = Math.random() < 0.2;
    for (let j = 0; j < count; j++) {
      const k = this.next; this.next = (this.next + 1) % this.N;
      let dx, dy, dz;
      if (ring) { const a = (j / count) * Math.PI * 2; dx = Math.cos(a); dy = Math.sin(a) * 0.35 + 0.1; dz = Math.sin(a); }
      else { const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u); dx = r * Math.cos(a); dy = u; dz = r * Math.sin(a); }
      const sp = speed * (ring ? 1 : 0.75 + Math.random() * 0.25), c = j % 2 ? c1 : c2;
      this.pos.set([p.x, p.y, p.z], k * 3); this.vel.set([dx * sp, dy * sp, dz * sp], k * 3); this.base.set(c, k * 3);
      this.max[k] = this.life[k] = 1.6 + Math.random() * 0.9;
    }
    if (audio && audio.ctx && audio.ctx.state === 'running') this.boom(audio, p);
  }
  // a distant thump with a crackle tail
  boom(audio, p) {
    const ctx = audio.ctx, out = audio.master || ctx.destination, t0 = ctx.currentTime + 0.25, len = 1.4;
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * len), ctx.sampleRate), d = buf.getChannelData(0);
    for (let k = 0; k < d.length; k++) { const t = k / ctx.sampleRate; d[k] = (Math.random() * 2 - 1) * (Math.exp(-t * 9) + (Math.random() < 0.004 ? 0.6 : 0) * Math.exp(-t * 2)); }
    const src = ctx.createBufferSource(); src.buffer = buf;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    const g = ctx.createGain(); g.gain.value = 0.35;
    src.connect(lp).connect(g).connect(out); src.start(t0);
  }
  update(dt, audio) {
    dt = Math.min(dt, 0.05);
    if ((this.t -= dt) <= 0) { this.launch(); if (Math.random() < 0.35) this.launch(); this.t = 0.7 + Math.random() * 1.6; }
    for (let s = this.shells.length - 1; s >= 0; s--) {
      const sh = this.shells[s]; sh.v.y -= 9.8 * dt; sh.p.addScaledVector(sh.v, dt);
      // the rising shell leaves a faint gold trail
      const k = this.next; this.next = (this.next + 1) % this.N;
      this.pos.set([sh.p.x, sh.p.y, sh.p.z], k * 3); this.vel.set([0, -1, 0], k * 3); this.base.set([1, 0.75, 0.3], k * 3); this.max[k] = this.life[k] = 0.4;
      if (sh.v.y < 2) { this.burst(sh.p, audio); this.shells.splice(s, 1); }
    }
    const P = this.pos, V = this.vel, C = this.col;
    for (let k = 0; k < this.N; k++) {
      if (this.life[k] <= 0) { this.alpha[k] = 0; continue; }
      this.life[k] -= dt;
      const drag = Math.exp(-1.6 * dt);
      V[k * 3] *= drag; V[k * 3 + 1] = V[k * 3 + 1] * drag - 6 * dt; V[k * 3 + 2] *= drag;
      P[k * 3] += V[k * 3] * dt; P[k * 3 + 1] += V[k * 3 + 1] * dt; P[k * 3 + 2] += V[k * 3 + 2] * dt;
      // fade out, with a crackle of twinkling as the stars burn down
      const f = Math.max(0, this.life[k] / this.max[k]), tw = f < 0.3 ? (Math.random() < 0.55 ? 1 : 0.15) : 1;
      this.alpha[k] = Math.min(1, f * 2.2) * tw;
      C[k * 3] = this.base[k * 3]; C[k * 3 + 1] = this.base[k * 3 + 1]; C[k * 3 + 2] = this.base[k * 3 + 2];
    }
    const ga = this.pts.geometry.attributes; ga.position.needsUpdate = ga.color.needsUpdate = ga.alpha.needsUpdate = true; this.mat.uniforms.scale.value = innerHeight * 0.5;
  }
  dispose() { this.root.remove(this.pts); this.pts.geometry.dispose(); this.mat.dispose(); }
}



// ---- the giant screen by the main grandstand: live top-8 timing in a race, the logo otherwise ----------
function drawBigScreen(race, dt) {
  const B = GFX.bigScreen; if (!B) return;
  B.t -= dt; if (B.t > 0) return; B.t = race ? 1 : 3;
  const g = B.canvas.getContext('2d'), W = 512, H = 288;
  g.fillStyle = '#05070b'; g.fillRect(0, 0, W, H);
  if (!race) {
    g.fillStyle = '#ff8000'; g.fillRect(0, H - 10, W, 10);
    g.font = '800 italic 64px "Saira Condensed", "Arial Narrow", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#fff'; g.fillText('APEX', W / 2 - 52, H / 2 - 10); g.fillStyle = '#ff8000'; g.fillText('GP', W / 2 + 76, H / 2 - 10);
    g.font = '600 22px "Saira Condensed", sans-serif'; g.fillStyle = '#9aa3ad'; g.fillText('GRAND PRIX', W / 2, H / 2 + 44);
  } else {
    const st = race.mode === 'race' ? race.standings() : race.cars.slice().sort((a, b) => (isFinite(a.bestLap) ? a.bestLap : 1e9) - (isFinite(b.bestLap) ? b.bestLap : 1e9));
    g.fillStyle = '#e10600'; g.fillRect(0, 0, W, 36);
    g.font = '800 24px "Saira Condensed", sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = '#fff';
    g.fillText(race.mode === 'race' ? `LAP ${Math.max(1, Math.min(race.laps, race.player.lap))} / ${race.laps}` : 'BEST LAPS', 14, 19);
    g.textAlign = 'right'; g.fillText(race.track.spec.name.toUpperCase(), W - 14, 19);
    st.slice(0, 8).forEach((c, i) => {
      const y = 48 + i * 30, me = c === race.player;
      if (me) { g.fillStyle = 'rgba(255,210,31,0.18)'; g.fillRect(0, y - 2, W, 28); }
      g.fillStyle = '#9aa3ad'; g.textAlign = 'right'; g.font = '700 20px "Saira Condensed", sans-serif'; g.fillText(String(i + 1), 34, y + 12);
      g.fillStyle = c.team.c1; g.fillRect(44, y + 2, 6, 20);
      g.fillStyle = me ? '#ffd21f' : '#fff'; g.textAlign = 'left'; g.font = '800 20px "Saira Condensed", sans-serif'; g.fillText(c.driver.name.toUpperCase(), 60, y + 12);
      g.fillStyle = '#9aa3ad'; g.textAlign = 'right'; g.font = '600 18px ui-monospace, monospace';
      const val = race.mode === 'race' ? (i === 0 ? 'LEADER' : '+' + Math.max(0, race.gapBetween(st[0], c)).toFixed(1)) : isFinite(c.bestLap) && c.bestLap > 0 ? fmtTime(c.bestLap) : '—';
      g.fillText(val, W - 14, y + 12);
    });
  }
  B.tex.needsUpdate = true;
}


// ---- career development you can see: extra wing elements, floor edge wings and cooling louvres per level ----
function addUpgradeParts(m, rd, team) {
  if (!m || !rd || m.upgradeParts) return;
  const g = new THREE.Group(); g.name = 'upgrades'; m.upgradeParts = g; m.body.add(g);
  const carbon = GFX.mats.carbon, accent = new THREE.MeshPhysicalMaterial({ color: team.c2, roughness: 0.35, clearcoat: 0.8 });
  const box = (w, h, d, mat, x, y, z, rz = 0, rx = 0) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); b.position.set(x, y, z); b.rotation.set(rx, 0, rz); b.castShadow = true; g.add(b); return b; };
  // aero: a third front-wing flap (1+), a stacked rear-wing gurney element (3+), endplate fences (5)
  if (rd.aero >= 1) box(0.16, 0.022, 1.5, accent, 2.32, 0.27, 0, 0.42);
  if (rd.aero >= 3) box(0.14, 0.028, 1.02, accent, -2.38, 1.12, 0, -0.35);
  if (rd.aero >= 5) for (const z of [-0.78, 0.78]) box(0.5, 0.16, 0.012, carbon, 2.25, 0.2, z);
  // grip: floor edge wings along each side (1+), a second element (3+), an edge strake (5)
  if (rd.grip >= 1) for (const z of [-0.87, 0.87]) box(1.5, 0.018, 0.12, carbon, 0.05, 0.075, z, 0, z > 0 ? 0.25 : -0.25);
  if (rd.grip >= 3) for (const z of [-0.84, 0.84]) box(1.1, 0.016, 0.09, accent, 0.25, 0.11, z, 0, z > 0 ? 0.35 : -0.35);
  if (rd.grip >= 5) for (const z of [-0.8, 0.8]) box(0.6, 0.12, 0.012, carbon, -0.9, 0.12, z);
  // power: cooling louvres cut into the top of the sidepods (2+), more of them (4+)
  const louvres = rd.power >= 4 ? 6 : rd.power >= 2 ? 3 : 0;
  for (let k = 0; k < louvres; k++) for (const z of [-0.5, 0.5]) box(0.05, 0.02, 0.26, carbon, -0.15 - k * 0.12, 0.6, z, 0.3);
}

// ---- errors: shown once on screen (so a screenshot tells us what happened) and kept for Settings
function reportError(err) {
  const msg = String((err && (err.stack || err.message)) || err).split('\n').slice(0, 2).join(' · ').slice(0, 220);
  console.error(err);
  try { store.set('lastError', { msg, at: new Date().toISOString(), build: window.APEX_BUILD || '' }); } catch (e) { /* storage full */ }
  if (reportError.shown === msg) return; reportError.shown = msg;
  Hud.flash('Something went wrong (the game kept going): ' + msg.slice(0, 90));
}
addEventListener('error', (e) => reportError(e.error || e.message));
addEventListener('unhandledrejection', (e) => { const r = e.reason; if (r && /googlevideo|youtube|spotify|peer/i.test(String(r.message || r))) return; reportError(r); });

// if the game was closed by the phone mid-race last time (out of memory), say so and lower the graphics a step
addEventListener('pagehide', () => store.set('running', null));
document.addEventListener('visibilitychange', () => { if (document.hidden) store.set('running', null); else if (App.session) store.set('running', { at: Date.now(), q: settings.quality }); });
function crashCheck() {
  const r = store.get('running', null); store.set('running', null);
  if (!r || Date.now() - r.at > 6 * 3600e3) return;
  const msg = { msg: `The game was closed unexpectedly during a session (${r.mode || 'race'} at ${r.track || 'a circuit'}, graphics ${['Low', 'Medium', 'High', 'Ultra'][r.q] || r.q}).`, at: new Date().toISOString(), build: window.APEX_BUILD || '' };
  store.set('lastError', msg);
  setTimeout(() => { const t = $('#pad-toast'); if (!t) return; t.textContent = 'The game closed unexpectedly last time. If it keeps happening, try Settings → Graphics → Smooth.'; t.hidden = false; setTimeout(() => (t.hidden = true), 7000); }, 1500);
}

// ---- menu -----------------------------------------------------------------------
const Menu = {
  // side panels over the showroom: circuits | teams | opts | career | online | settings (null closes)
  // the settings panel over a paused session; closing it returns to the pause card
  raceSettings(on) {
    if (!on && !document.body.classList.contains('race-settings')) return;
    document.body.classList.toggle('race-settings', on);
    $('#menu').hidden = !on; $('#pause').hidden = on || !App.paused;
    if (on) this.drawer('settings'); else delete $('#menu').dataset.drawer;
    if (!on && Weekend.reopen) Weekend.backToHub();
  },
  drawer(d) {
    const m = $('#menu');
    if (!d && App.session) { this.raceSettings(false); return; }
    if (!d) { delete m.dataset.drawer; if (Weekend.reopen) Weekend.backToHub(); return; }
    m.dataset.drawer = d;
    $('#drawer-title').textContent = { circuits: 'Circuit', teams: 'Team and driver', opts: 'Race settings', career: 'Career', online: 'Online race', settings: 'Settings' }[d];
    if (d === 'opts') $('#race-opts').open = true;
    const tab = d === 'settings' ? ($$('.tab').find((t) => t.getAttribute('aria-selected') === 'true' && t.dataset.panel !== 'p-race') || $$('.tab')[1]) : $$('.tab')[0];
    tab.click(); $('.menu-inner').scrollTop = 0;
    // open lists at the current pick
    const cur = d === 'teams' ? $('.team.sel') : d === 'circuits' ? $('.circuit[aria-pressed="true"]') : null;
    if (cur) { const mi = $('.menu-inner'); mi.scrollTop += cur.getBoundingClientRect().top - mi.getBoundingClientRect().top - 70; }  },
  // ‹ › on the bottom-bar pickers
  cycle(kind, dir) {
    if (kind === 'circuit') {
      const k = TRACKS.findIndex((t) => t.id === settings.track), spec = TRACKS[(k + dir + TRACKS.length) % TRACKS.length];
      settings.track = spec.id; App.preview(spec.id);
    } else {
      const all = TEAMS.flatMap((t) => t.drivers.map((d) => [t.id, d.code]));
      const k = all.findIndex(([t, c]) => t === settings.team && c === settings.driver), [t, c] = all[(Math.max(0, k) + dir + all.length) % all.length];
      settings.team = t; settings.driver = c; App.preview(settings.track);
    }
    saveSettings(); this.sync();
  },
  // online room panel
  initOnline() {
    $('#on-name').value = store.get('netname', '') || '';
    const name = () => { const v = $('#on-name').value.trim() || 'Player'; store.set('netname', v); return v; };
    const need = () => { if (Net.available()) return true; $('#on-msg').textContent = 'Online play needs an internet connection (the connection library could not load).'; return false; };
    $('#on-create').onclick = () => need() && Net.create(name());
    $('#on-join').onclick = () => { const c = $('#on-code').value.trim(); if (c.length < 5) { $('#on-msg').textContent = 'Enter the 5-letter room code.'; return; } if (need()) Net.join(c, name()); };
    $('#on-start').onclick = () => Net.startRace();
    $('#on-leave').onclick = () => Net.leave();
    Net.onChange = () => {
      $('#on-msg').textContent = Net.msg ? Net.msg.text : ''; $('#on-msg').dataset.kind = Net.msg ? Net.msg.kind || '' : '';
      const ol = $('#on-players'); ol.innerHTML = '';
      for (const p of Net.players) {
        const li = document.createElement('li'), tm = TEAMS.find((t) => t.id === p.team), dev = { pc: '💻 PC', phone: '📱 Phone', tablet: '📱 Tablet' }[p.device] || '';
        li.innerHTML = `<span class="livery" style="background:linear-gradient(100deg, ${tm ? tm.c1 : '#888'} 0 58%, ${tm ? tm.c2 : '#666'} 58% 74%, ${tm ? tm.c3 : '#444'} 74% 100%)"></span><b></b><small></small>`;
        li.querySelector('b').textContent = `${p.name}${p.key === Net.me ? ' (you)' : ''}${p.host ? ' · host' : ''}`;
        li.querySelector('small').textContent = `${tm ? tm.name : ''} #${p.num}${dev ? ' · ' + dev : ''}`; ol.appendChild(li);
      }
      // the race everyone will get: the host's settings
      const hc = Net.host ? Net.cfg() : Net.hostCfg, ht = hc && TRACKS.find((t) => t.id === hc.track);
      $('#on-cfg').hidden = !ht || !Net.peer;
      if (ht) $('#on-cfg').textContent = `Race: ${ht.name} · ${hc.laps} laps · ${{ dry: 'Dry', mixed: 'Changing weather', wet: 'Wet' }[hc.weather] || hc.weather} · ${{ auto: 'Sunny', day: 'Sunny', overcast: 'Overcast', sunset: 'Sunset', night: 'Night' }[hc.tod] || 'Sunny'}${Net.host ? ' (change these at the bottom and in Race settings)' : ''}`;
      $('#on-start').hidden = !(Net.host && Net.me); $('#on-leave').hidden = !Net.peer;
      $('#on-start').textContent = Net.players.length > 1 ? `Start race for everyone (${Net.players.length} drivers)` : 'Start race (waiting for friends… or race alone)';
    };
    Net.onStart = (m) => App.startOnline(m);
    Net.onState = (k, st) => { const S = App.session; if (S && S.online) { S.race.setRemoteState(k, st, S.race.time); const c = S.race.cars.find((x) => x.remote === k); if (c) c.netSeen = performance.now(); } };
    Net.onFinish = (k) => { const S = App.session; if (!S || !S.online) return; const c = S.race.cars.find((x) => x.remote === k); if (c) Hud.flash(`${c.driver.name} finished`); };
    Net.onLeft = (k) => {
      const S = App.session; if (!S || !S.online) return;
      for (const c of S.race.cars.filter((x) => x.remote && (k === '*' || x.remote === k))) if ((Net.players = Net.players.filter((p) => p.key !== c.remote)), S.race.adoptAI(c)) Hud.flash(`${c.driver.name} lost connection: the AI brings their car home`);
    };
  },
  init() {
    this.initOnline();
    // circuits
    const grid = $('#circuits');
    TRACKS.forEach((spec) => {
      const T = App.getTrack(spec.id);
      const b = document.createElement('button'); b.className = 'circuit'; b.dataset.id = spec.id; b.type = 'button';
      b.innerHTML = `<canvas width="240" height="150"></canvas><span class="c-name">${spec.name}</span><span class="c-meta">${spec.country} · ${(T.length / 1000).toFixed(3)} km · ${T.corners} corners</span><span class="c-style">${spec.style}</span>`;
      drawMiniMap(b.querySelector('canvas'), T);
      if (T.hasElev) {
        // the lap's height profile under the map: start/finish on the left, the climbs and drops along the lap
        let lo = Infinity, hi = -Infinity; for (const h of T.h) { lo = Math.min(lo, h); hi = Math.max(hi, h); }
        const cv = document.createElement('canvas'); cv.className = 'c-prof'; cv.width = 240; cv.height = 30; cv.title = 'Height round the lap: ' + Math.round(hi - lo) + ' m from lowest to highest';
        const g = cv.getContext('2d'), span = Math.max(12, hi - lo), N = 120;
        g.beginPath(); g.moveTo(0, 30);
        for (let k = 0; k <= N; k++) { const i = Math.floor((k / N) * (T.n - 1)); g.lineTo((k / N) * 240, 27 - ((T.h[i] - lo) / span) * 22); }
        g.lineTo(240, 30); g.closePath(); g.fillStyle = 'rgba(255,210,31,0.22)'; g.fill(); g.strokeStyle = 'rgba(255,210,31,0.85)'; g.lineWidth = 1.5; g.stroke();
        b.querySelector('canvas').after(cv);
        const meta = b.querySelector('.c-meta'); if (meta) meta.textContent += ` · ${Math.round(hi - lo)} m climb`;
      }
      b.onclick = () => { settings.track = spec.id; settings.laps = Math.max(1, Math.min(settings.laps, 60)); saveSettings(); this.sync(); App.preview(spec.id); this.drawer(null); };
      grid.appendChild(b);
    });
    this.buildTeams();
    this.buildRoster();
    // segmented controls
    $$('[data-set]').forEach((el) => {
      el.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-v]'); if (!btn) return;
        const key = el.dataset.set; let v = btn.dataset.v;
        if (v === 'true') v = true; else if (v === 'false') v = false; else if (!isNaN(+v) && key !== 'grid') v = +v;
        if (key === 'preset') { this.applyPreset(v); this.sync(); return; }
        if (key === 'difficulty') { this.applyLevel(v); this.sync(); return; }
        if (key === 'touchSteer' && v === 'tilt') {
          Tilt.ask().then((r) => {
            if (r === 'granted') { $('#tilt-msg').innerHTML = 'Tilt is on. Hold the phone sideways like a steering wheel and turn it: the dot should follow. Straight ahead is however you hold it when the race starts; the <b>Centre</b> button resets it.'; Tilt.centre(); }
            else { settings.touchSteer = 'buttons'; saveSettings(); this.sync(); $('#tilt-test').hidden = false; $('#tilt-msg').textContent = r === 'unsupported' ? 'This device has no motion sensor, so tilt steering is not available.' : 'Motion access was not allowed. On iPhone: close the game, open it again and tap Tilt the phone, then choose Allow.'; }
          });
        }
        settings[key] = v; saveSettings(); this.sync();
        if (key === 'engineSound') { App.audio.start(); App.audio.useBank(v).then(() => { if (!App.session) App.audio.previewRev(); }); } // (a quick rev to hear it)
        if (App.session) { App.applyLive(key); return; }
        if (key === 'quality') { App.setupComposer(); App.resize(); App.preview(settings.track); App.loadHQ(); }
        if (key === 'autoRes') { App.resScale = 1; App.resize(); }
        if (key === 'ao') { App.setupComposer(); App.resize(); }
        if (key === 'tod') App.preview(settings.track);
        if (key === 'camera' && App.session) App.session.camMode = v;
      });
    });
    const range = (id, key, fmt, scale = 1) => {
      if (!$(id)) return;
      const el = $(id); el.value = settings[key] * scale;
      const out = $(id + '-out'); const upd = () => { settings[key] = +el.value / scale; out.textContent = fmt(settings[key]); saveSettings(); if (key === 'volume') App.audio.setVolume(settings.volume); if (key === 'sfx') App.audio.setFx(settings.sfx); if (this.sync) this.sync(); };
      el.addEventListener('input', upd); out.textContent = fmt(settings[key]);
    };
    range('#laps', 'laps', (v) => `${v} laps`); range('#opps', 'opponents', (v) => `${v} cars`); range('#traffic', 'traffic', (v) => (v ? `${v} cars` : 'None')); range('#aipace', 'aiPace', (v) => `${Math.round(v * 100)}%`, 100);
    range('#sfx', 'sfx', (v) => `${Math.round(v * 100)}%`, 100); range('#voicevol', 'voiceVol', (v) => `${Math.round(v * 100)}%`, 100);
    range('#fov', 'fov', (v) => `${v}°`); range('#vol', 'volume', (v) => `${Math.round(v * 100)}%`, 100);
    range('#tsens', 'touchSens', (v) => `${v.toFixed(1)}×`, 10); range('#dz', 'deadzone', (v) => `${Math.round(v * 100)}%`, 100); range('#lin', 'linearity', (v) => v.toFixed(1), 10); range('#ffbs', 'wheelFfb', (v) => `${Math.round(v * 100)}%`, 100); range('#ffbd', 'wheelDamp', (v) => `${Math.round(v * 100)}%`, 100);
    $('#ffb-connect').onclick = () => FFB.connect(); FFB.ui();
    // stepped menu
    // career and online need their own panel; the other modes race straight from the showroom
    $$('.modes button').forEach((b) => b.addEventListener('click', () => setTimeout(() => {
      const wasCareer = this.lastMode === 'career', isCareer = settings.mode === 'career'; this.lastMode = settings.mode; if (!isCareer) $('#season-end').hidden = true;
      if (wasCareer !== isCareer && Career.data) App.preview(isCareer && Career.track() ? Career.track().id : settings.track);
      this.drawer(isCareer || settings.mode === 'online' ? settings.mode : null);
    }, 0)));
    this.lastMode = settings.mode;
    $('#m-gear').onclick = () => this.drawer($('#menu').dataset.drawer === 'settings' ? null : 'settings');
    $('#drawer-close').onclick = () => this.drawer(null);
    $$('.pick-body').forEach((b) => (b.onclick = () => this.drawer(b.dataset.open)));
    $$('.pick .arr').forEach((b) => (b.onclick = () => this.cycle(b.closest('.pick').id === 'pick-circuit' ? 'circuit' : 'team', +b.dataset.d)));
    $('#open-opts').onclick = () => this.drawer('opts');
    $$('.tab').forEach((t) => (t.onclick = () => { $$('.tab').forEach((x) => x.setAttribute('aria-selected', x === t)); $$('.panel').forEach((p) => (p.hidden = p.id !== t.dataset.panel)); }));
    $('#start').onclick = () => { if (settings.touchSteer === 'tilt' && (IS_TOUCH || settings.touch === 'on')) Tilt.ask(); (settings.mode === 'race' && settings.weekend !== 'race' ? Weekend.begin() : App.start()); };
    Setup.init();
    // drag the empty showroom to spin the car
    const menu = $('#menu');
    menu.addEventListener('pointerdown', (e) => { if (e.target !== menu) return; App.spinDrag = { x: e.clientX }; menu.setPointerCapture(e.pointerId); });
    menu.addEventListener('pointermove', (e) => { if (!App.spinDrag) return; App.previewSpin += (e.clientX - App.spinDrag.x) * 0.012; App.spinDrag.x = e.clientX; });
    const endSpin = () => { if (App.spinDrag) { App.spinDrag = null; App.spinTouched = performance.now(); } };
    menu.addEventListener('pointerup', endSpin); menu.addEventListener('pointercancel', endSpin);
    // showroom keys, like the bumpers in console racers: Q/E change mode, Enter starts, Esc closes a panel
    addEventListener('keydown', (e) => {
      if ($('#menu').hidden || App.session || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
      const modes = $$('.modes button');
      if (e.code === 'KeyQ' || e.code === 'KeyE') { const k = modes.findIndex((b) => b.dataset.v === settings.mode); modes[(k + (e.code === 'KeyE' ? 1 : -1) + modes.length) % modes.length].click(); }
      else if (e.code === 'Escape' && $('#menu').dataset.drawer) this.drawer(null);
      else if (e.code === 'Enter' && !$('#menu').dataset.drawer && !$('#start').hidden && document.activeElement === document.body) App.start();
    });
    $('#p-resume').onclick = () => App.togglePause(false);
    $('#p-restart').onclick = () => App.restart();
    $('#p-settings').onclick = () => this.raceSettings(true);
    $('#p-replay').onclick = () => Replay.open('pause');
    $('#p-tv').onclick = () => { Replay.setTV(!Replay.tvOn); $('#p-tv').textContent = Replay.tvOn ? 'Back to driving' : 'Watch on TV'; App.togglePause(false); };
    $('#r-replay').onclick = () => Replay.open('results');
    $('#r-high').onclick = () => Replay.open('highlights');
    Replay.init(); Pads.init(); FFB.init();
    setInterval(() => Awake.sync(), 1000); addEventListener('pointerup', () => { Awake.failT = -1e9; Awake.sync(); }, true); // (a refused lock is tried again on a tap)
    // tilt test meter in Settings: the dot follows the phone while the Controls tab is open
    setInterval(() => { const d = $('#tilt-test-dot'); if (!d || $('#tilt-test').hidden || App.session) return; if (!Tilt.zeroSet && Tilt.have) { Tilt.centre(); Tilt.zeroSet = true; } d.style.transform = `translateX(${-Tilt.steer(settings) * 0.45 * (d.parentElement.clientWidth || 200)}px)`; }, 50);
    setInterval(() => { const S = App.session; if (!S || App.paused || !$('#results').hidden || Replay.on) Pads.nav(); }, 16);
    $('#p-skipform').onclick = () => App.skipFormation(); $('#fb-skip').onclick = (e) => { e.currentTarget.blur(); App.skipFormation(); };
    $('#p-garage').onclick = () => { const r = App.session.race, P = r.player, cmp = P.pitReq || P.compound; if (r.toBox(P, cmp)) { App.togglePause(false); Hud.banner(`In the pit box: ${COMPOUNDS[cmp].name} tyres going on`, 'info'); } };
    // PC race buttons drive the same actions as the keys: held while the mouse is down, a press when released
    $$('#pc-btns [data-act]').forEach((b) => {
      const a = b.dataset.act, st = App.input.touch.btn;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (a === 'settings') { App.togglePause(true); Menu.raceSettings(true); return; }
        st[a] = 2; b.classList.add('down');
      });
      const up = () => { if (a !== 'settings') st[a] = st[a] === 2 ? 1 : 0; b.classList.remove('down'); };
      b.addEventListener('pointerup', up); b.addEventListener('pointerleave', up); b.addEventListener('pointercancel', up);
    });
    // the hidden YouTube player can take keyboard focus (a click on it, or it starting up): while driving,
    // hand focus straight back so Esc, C, steering and everything else keep reaching the game
    const reclaim = () => { const a = document.activeElement; if (App.session && !App.paused && a && (a.tagName === 'IFRAME' || a.closest?.('#menu'))) { a.blur(); window.focus(); } };
    addEventListener('blur', () => setTimeout(reclaim, 60));
    $('#view').addEventListener('pointerdown', reclaim); $('#hud').addEventListener('pointerdown', reclaim);
    setInterval(reclaim, 1000);
    $('#p-quit').onclick = () => App.quit();
    $('#r-again').onclick = () => {
      if (App.cfg && App.cfg.online) { if (Net.host) Net.startRace(); return; }
      if ($('#results').dataset.wk) { Weekend.drive(); return; } // the weekend hub: the next session
      if (App.cfg && App.cfg.wkSession === 'S' && Weekend.w) { const w = Weekend.w; w.done.push('S'); w.idx++; Weekend.save(); Weekend.hub('S'); return; } // after the sprint: on with the weekend
      if (App.cfg && App.cfg.quali) { const g = Career.pendingGrid; App.quit(); setTimeout(() => Career.startRace(g), 50); return; }
      if (App.cfg && App.cfg.career) { $('#r-menu').hidden = false; App.quit(); return; } // (sprints are recorded when the results show)
      App.restart();
    };
    $('#r-menu').onclick = () => { const wk = $('#results').dataset.wk; delete $('#results').dataset.wk; $('#results').hidden = true; if (wk && Weekend.w && Weekend.w.kind !== 'career') Weekend.clear(); if (App.session) App.quit(); else { $('#menu').hidden = false; Career.render(); } };
    $('#podium-ui').addEventListener('pointerdown', (e) => { e.preventDefault(); Podium.end(); }); // tap or click skips the ceremony
    $('#p-finishq').onclick = () => { $('#pause').hidden = true; App.paused = false; App.session.qualiDone = true; if (App.cfg && App.cfg.wkSession) Weekend.endSession(App.session.race); else Career.finishQuali(App.session.race); };
    $('#r-skip').onclick = () => Weekend.skip();
    $('#r-setup').onclick = () => Weekend.openSetup();
    Career.init();
    this.buildBinds();
    this.sync();
    setInterval(() => this.padStatus(), 700);
  },
  // a team card: car portrait, pace tier, car ratings and each driver's rating
  teamCardHTML(tm) {
    const st = teamStats(tm), bar = (label, v) => `<div class="st"><span>${label}</span><i><s style="width:${v}%"></s></i><b>${v}</b></div>`;
    return `<img class="t-car" alt="" data-team="${tm.id}"><span class="livery" style="background:${tm.split ? `linear-gradient(180deg, ${tm.c2} 0 50%, ${tm.c1} 50% 100%)` : `linear-gradient(100deg, ${tm.c1} 0 58%, ${tm.c2} 58% 74%, ${tm.c3} 74% 100%)`}"></span>
      <span class="t-head"><span class="t-name"></span><span class="t-tier tier-${st.tier}">${st.tierLabel} · P${st.rank}</span></span>
      <div class="t-stats">${bar('Power', st.power)}${bar('Downforce', st.aero)}${bar('Drivers', st.drivers)}${bar('Overall', st.overall)}</div>`;
  },
  // render team car portraits (one at a time so the menu stays responsive)
  fillCarImages(root = document) {
    const imgs = $$('img.t-car', root).filter((im) => !im.src);
    // (not while racing: each one builds and draws a whole car, a stutter at the start of a race begun before they were done)
    const step = () => { if (App.session) { setTimeout(step, 1000); return; } const im = imgs.shift(); if (!im) return; const url = App.carThumb(TEAMS.find((t) => t.id === im.dataset.team)); if (url) im.src = url; requestAnimationFrame(step); };
    requestAnimationFrame(step);
  },
  buildTeams() {
    const tg = $('#teams'); tg.innerHTML = '';
    TEAMS.forEach((tm) => {
      const d = document.createElement('div'); d.className = 'team'; d.dataset.id = tm.id;
      d.innerHTML = this.teamCardHTML(tm) + `<span class="t-drivers">${tm.drivers.map((dr) => `<button type="button" class="drv" data-team="${tm.id}" data-code="${dr.code}"><b></b> <span></span><em title="Driver rating">${driverRating(dr)}</em></button>`).join('')}</span>`;
      d.querySelector('.t-name').textContent = tm.name;
      d.querySelectorAll('.drv').forEach((b, k) => { b.querySelector('b').textContent = tm.drivers[k].num; b.querySelector('span').textContent = tm.drivers[k].name; });
      tg.appendChild(d);
    });
    $$('.drv').forEach((b) => (b.onclick = () => { settings.team = b.dataset.team; settings.driver = b.dataset.code; saveSettings(); this.sync(); App.preview(settings.track); this.drawer(null); }));
    this.sync && this.sync();
    this.fillCarImages(tg);
  },
  // rename teams and drivers (kept on this device only)
  buildRoster() {
    const body = $('#roster-body'); body.innerHTML = '';
    TEAMS.forEach((tm) => {
      const sec = document.createElement('div'); sec.className = 'roster-team';
      sec.innerHTML = `<span class="livery" style="background:${tm.split ? `linear-gradient(180deg, ${tm.c2} 0 50%, ${tm.c1} 50% 100%)` : `linear-gradient(100deg, ${tm.c1} 0 58%, ${tm.c2} 58% 74%, ${tm.c3} 74% 100%)`}"></span>
        <label>Team <input type="text" maxlength="28" data-k="team" data-t="${tm.id}" id="ro-${tm.id}"></label>
        ${tm.drivers.map((dr, k) => `<div class="roster-drv"><label>Driver ${k + 1} <input type="text" maxlength="28" data-k="name" data-t="${tm.id}" data-i="${k}" id="ro-${tm.id}-${k}-n"></label><label>Code <input type="text" maxlength="3" data-k="abbr" data-t="${tm.id}" data-i="${k}" id="ro-${tm.id}-${k}-a" class="ro-code"></label><label>No. <input type="number" min="1" max="99" data-k="num" data-t="${tm.id}" data-i="${k}" id="ro-${tm.id}-${k}-u" class="ro-num"></label></div>`).join('')}`;
      sec.querySelector('[data-k="team"]').value = tm.name;
      tm.drivers.forEach((dr, k) => { sec.querySelector(`#ro-${tm.id}-${k}-n`).value = dr.name; sec.querySelector(`#ro-${tm.id}-${k}-a`).value = dr.abbr || dr.code; sec.querySelector(`#ro-${tm.id}-${k}-u`).value = dr.num; });
      body.appendChild(sec);
    });
    $('#roster-save').onclick = () => {
      const edits = TEAMS.map((tm) => ({ id: tm.id, name: $(`#ro-${tm.id}`).value.trim(), drivers: tm.drivers.map((dr, k) => ({ name: $(`#ro-${tm.id}-${k}-n`).value.trim(), abbr: $(`#ro-${tm.id}-${k}-a`).value.trim(), num: clamp(parseInt($(`#ro-${tm.id}-${k}-u`).value, 10) || dr.num, 1, 99) })) }));
      store.set('roster', edits); applyRoster(edits); this.afterRoster('Saved. The new names show everywhere in the game.');
    };
    $('#roster-reset').onclick = () => { store.set('roster', null); applyRoster(null); this.buildRoster(); this.afterRoster('Back to the original names.'); };
  },
  afterRoster(msg) {
    GFX.tex.garage = makeGarageTex(); this.buildTeams(); Career.render(); App.preview(settings.track);
    $('#roster-msg').textContent = msg;
  },
  // the start bar's names never get cut off: shrink a little, then fall back to a shorter form (phones, small windows)
  fitPickers(spec, dr) {
    const fit = (el, texts, min) => {
      if (!el || !el.offsetParent) { if (el) el.textContent = texts[0]; return; }
      el.style.fontSize = ''; const base = parseFloat(getComputedStyle(el).fontSize) || 15;
      for (const t of texts) {
        el.textContent = t;
        for (let f = base; f >= min; f -= 0.5) { el.style.fontSize = f + 'px'; if (el.scrollWidth <= el.clientWidth + 1) return; }
      }
      el.style.fontSize = min + 'px'; // the shortest form at the smallest size (still whole words)
    };
    const short = spec.name.replace(/^(Autodromo|Autódromo|Circuit de l'|Circuit de)\s*/i, '').replace(/\s+(Street Circuit|Circuit|Raceway|Ring|Park|Sands)$/i, '');
    fit($('#pc-name'), [spec.name, short], 12);
    fit($('#pt-name'), [dr.name, dr.name.split(' ').slice(-1)[0]], 12);
    const sum = $('#opts-sum').textContent;
    fit($('#opts-sum2'), [sum, sum.replace(/ tyres$/, '').replace(' rivals', ' cars'), sum.split(' · ').slice(0, 3).join(' · ')], 10);
  },
  sync() {
    { const el = $('#gpu-note'); if (el && !el.dataset.done && App.renderer) { el.dataset.done = 1;
      el.innerHTML = App.remoteGPU
        ? '<b>⚠ You are playing through Remote Desktop</b>, which gives the game no graphics card (it draws on the processor and sends every frame over the connection), so it runs very slowly. Play directly on that computer, or stream it with a game-streaming app such as <b>Parsec</b> or <b>Moonlight</b> (both free), which use the real graphics card.'
        : App.softGPU
        ? '<b>⚠ Your browser is not using your graphics card</b> (it is drawing the 3D on the processor: <i>' + App.gpuName + '</i>), which makes the game around ten times slower. To fix it in <b>Chrome or Edge</b>: open Settings → System → turn on <b>Use graphics acceleration when available</b> → Relaunch. If it is already on, update your graphics driver. On a laptop with two graphics chips: Windows Settings → System → Display → Graphics → choose your browser → <b>High performance</b>.'
        : App.weakGPU
          ? 'Graphics in use: <b>' + App.gpuName + '</b>, a light chip built into the processor. For a smooth race pick <b>Lite</b>: made for built-in graphics (about 720p scaled to your screen, no screen effects, simpler paint, the resolution adjusts itself to hold the frame rate). <button type="button" class="btn" id="gpu-smooth">Use Lite</button>'
          : 'Graphics card in use: <b>' + (App.gpuName || 'unknown') + '</b>';
      el.classList.toggle('warn-box', !!App.softGPU);
      const b = $('#gpu-smooth'); if (b) b.onclick = () => { this.applyPreset('lite'); this.sync(); Hud.flash('Lite preset on'); }; } }
    $$('.circuit').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === settings.track));
    $$('.drv').forEach((b) => b.setAttribute('aria-pressed', b.dataset.team === settings.team && b.dataset.code === settings.driver));
    $$('.team').forEach((t) => t.classList.toggle('sel', t.dataset.id === settings.team));
    settings.preset = this.presetOf(); settings.difficulty = this.levelOf();
    $('#tilt-test').hidden = settings.touchSteer !== 'tilt' && !$('#tilt-msg').textContent.includes('not');
    if (typeof Net !== 'undefined' && Net.host && Net.peer) { const k = JSON.stringify(Net.cfg()); if (k !== this.lastCfg) { this.lastCfg = k; Net.pushCfg(); Net.onChange && Net.onChange(); } } $('#perf').hidden = !settings.showPerf || !App.session;
    $$('[data-set]').forEach((el) => $$('button[data-v]', el).forEach((b) => b.setAttribute('aria-pressed', String(settings[el.dataset.set]) === b.dataset.v)));
    const spec = TRACKS.find((t) => t.id === settings.track), team = TEAMS.find((t) => t.id === settings.team), dr = team.drivers.find((d) => d.code === settings.driver) || team.drivers[0];
    const career = settings.mode === 'career';
    $('#sum').innerHTML = career ? (Career.data ? `<b>Career</b> · ${Career.data.name}, ${TEAMS.find((t) => t.id === Career.data.teamId).name} · Season ${Career.data.season}` : '<b>Career</b> · create your driver to begin')
      : `<b>${{ race: 'Grand Prix', trial: 'Time trial', practice: 'Practice' }[settings.mode] || ''}</b> · ${spec.name} · ${dr.name}, ${team.name}${settings.mode === 'race' ? ` · ${settings.laps} laps, ${settings.opponents} rivals` : ''}`;
    const online = settings.mode === 'online';
    const prac = settings.mode === 'practice';
    $('#race-only').hidden = settings.mode !== 'race' && !online && !prac; $('#opps').closest('.row').hidden = online || prac; $('#aipace').closest('.row').hidden = online || (prac && !settings.traffic);
    $('[data-set="grid"]').closest('.row').hidden = online || prac; $('#laps').closest('.row').hidden = prac; $('#traffic-row').hidden = !prac;
    const cmp = { S: 'Soft', M: 'Medium', H: 'Hard', I: 'Inters', W: 'Wets' }[settings.compound] || 'Medium', wx = { dry: 'Dry', mixed: 'Changing weather', wet: 'Wet' }[settings.weather];
    $('#opts-sum').textContent = settings.mode === 'race' ? `${settings.laps} laps · ${settings.opponents} rivals · ${wx} · ${cmp} tyres` : prac ? `${settings.traffic ? settings.traffic + ' cars on track' : 'Track to yourself'} · ${wx} · ${cmp} tyres` : online ? `${settings.laps} laps · ${wx} · ${cmp} tyres` : `${cmp} tyres`;
    const wk = settings.mode === 'race' && settings.weekend !== 'race';
    $('#weekend-row').hidden = settings.mode !== 'race'; if (settings.mode === 'race') $('[data-set="grid"]').closest('.row').hidden = wk;
    $('#praclen-row').hidden = !(settings.mode === 'race' && settings.weekend === 'full');
    if (wk) $('#opts-sum').textContent = (settings.weekend === 'full' ? 'Full weekend · ' : 'Qualifying + ') + $('#opts-sum').textContent;
    Setup.sync();
    $('#career').hidden = !career; $$('.free-only').forEach((el) => (el.hidden = career)); $('#start').hidden = career || online; $('#online').hidden = !online;
    $('#pc-name').textContent = spec.name; $('#pc-meta').textContent = spec.country;
    $('#pt-name').textContent = dr.name; $('#pt-meta').textContent = team.name;
    const st = teamStats(team);
    $('#pt-stats').innerHTML = [['PWR', st.power], ['AERO', st.aero], ['DRV', st.drivers]].map(([k, v]) => `<i><em>${k}</em><u><s style="width:${Math.max(0, (v - 40) / 59 * 100).toFixed(0)}%"></s></u></i>`).join('') + `<i class="ovr"><em>OVR</em><b>${st.overall}</b></i>`;
    $('#opts-sum2').textContent = $('#opts-sum').textContent;
    this.fitPickers(spec, dr);
    $('#pickers').hidden = career; $('.startbar').hidden = career;
    { const guest = online && typeof Net !== 'undefined' && Net.peer && !Net.host; $('#pick-circuit').hidden = guest; $('#open-opts').hidden = guest; } // a guest races the host's circuit and settings
    $('#start').textContent = settings.mode === 'race' && settings.weekend === 'quali' ? 'Start qualifying' : { race: 'Start race', practice: 'Start practice', trial: 'Start trial' }[settings.mode] || 'Start';
    if (online) $('#sum').innerHTML = `<b>Online</b> · ${Net.code ? `room ${Net.code} · ${Net.players.length} driver${Net.players.length === 1 ? '' : 's'}` : 'create or join a room'} · ${spec.name}, ${settings.laps} laps`;
  },
  // difficulty: one tap sets every driving aid and the AI pace
  levels() {
    return {
      beginner: { tc: 2, abs: true, steerAssist: true, stab: 2, brakeAssist: true, aiPace: 0.88, damage: 'visual' },
      intermediate: { tc: 1, abs: true, steerAssist: true, stab: 1, brakeAssist: false, aiPace: 0.96, damage: 'real' },
      pro: { tc: 0, abs: false, steerAssist: false, stab: 0, brakeAssist: false, aiPace: 1.0, damage: 'real' },
    };
  },
  levelOf() { const L = this.levels(); return Object.keys(L).find((k) => Object.entries(L[k]).every(([o, v]) => (typeof v === 'string' ? settings[o] === v : Math.abs((+settings[o]) - (+v)) < 0.005))) || 'custom'; },
  applyLevel(name) {
    const L = this.levels()[name]; if (!L) return;
    Object.assign(settings, L); saveSettings();
    const r = $('#aipace'); if (r) { r.value = Math.round(settings.aiPace * 100); r.dispatchEvent(new Event('input')); }
  },
  // graphics presets: each sets the options that matter most for smoothness vs looks; any other mix shows as Custom
  presets() {
    return {
      lite: { quality: 0, mirrors: false, autoRes: true, heat: false },
      smooth: { quality: 1, mirrors: false, autoRes: true },
      balanced: { quality: 2, mirrors: !IS_TOUCH, autoRes: IS_TOUCH },
      beautiful: { quality: 3, mirrors: true, autoRes: false },
    };
  },
  presetOf() {
    const P = this.presets();
    return Object.keys(P).find((k) => Object.entries(P[k]).every(([o, v]) => settings[o] === v)) || 'custom';
  },
  applyPreset(name) {
    const p = this.presets()[name]; if (!p) return;
    Object.assign(settings, p); saveSettings();
    if (App.session) { App.resScale = 1; App.applyLive('quality'); return; }
    App.setupComposer(); App.resScale = 1; App.resize(); App.preview(settings.track); App.loadHQ();
  },
  buildBinds() {
    const tb = $('#binds'); tb.innerHTML = '';
    const pk = Pads.kind(App.input.pad()), desc = (b) => Pads.label(b, pk);
    ACTIONS.forEach(([a, label]) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${label}</td><td class="keys">${(KEYMAP[a] || []).map((k) => `<kbd>${k.startsWith('Arrow') ? { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }[k] : k.replace('Key', '').replace('Bracket', '').replace(/(Shift|Control|Alt)Right/, '$1 R').replace(/(Shift|Control|Alt)Left/, '$1 L')}</kbd>`).join(' ')}</td><td class="pad">${desc(App.input.binds.map[a])}</td><td><button type="button" class="bind" data-a="${a}">Bind</button></td>`;
      tb.appendChild(tr);
    });
    $$('.bind', tb).forEach((b) => (b.onclick = () => {
      $('#bind-msg').textContent = `Move or press the control for “${ACTIONS.find((x) => x[0] === b.dataset.a)[1]}”. For a steering axis, turn fully in that direction and hold.`;
      b.textContent = 'Listening…';
      App.input.beginCapture(b.dataset.a, null, (res, err) => { $('#bind-msg').textContent = err || 'Saved.'; this.buildBinds(); });
    }));
    $('#bind-reset').onclick = () => { App.input.resetBinds(); this.buildBinds(); $('#bind-msg').textContent = 'Controller bindings reset to the standard gamepad layout.'; };
  },
  padStatus() {
    const pads = App.input.pads();
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && IS_TOUCH);
    const none = !ios ? 'No controller detected. Connect one and press any button.'
      : 'No controller yet. Xbox controller: hold the small pair button on its top until the Xbox logo flashes fast, pick it in Settings → Bluetooth on this ' + (/iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone') + ', then come back and press A.'
        + (navigator.standalone ? ' If the game still doesn\'t see it, open it in Safari: the Home Screen app can miss controllers.' : '');
    $('#pads').textContent = pads.length ? pads.map((p) => `${Pads.name(Pads.kind(p))}: ${p.id.replace(/\(.*?\)/g, '').trim() || 'connected'}${store.get('bindsByPad', {})[p.id] ? ' · your saved setup' : ''}`).join(', ') : none;
  },
};

function drawMiniMap(canvas, T) {
  const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, b = T.bounds;
  const sc = Math.min((w - 24) / (b.maxX - b.minX), (h - 24) / (b.maxY - b.minY));
  const ox = (w - (b.maxX - b.minX) * sc) / 2, oy = (h - (b.maxY - b.minY) * sc) / 2;
  const tf = (x, y) => [(x - b.minX) * sc + ox, h - ((y - b.minY) * sc + oy)];
  g.lineJoin = g.lineCap = 'round';
  g.beginPath(); for (let i = 0; i <= T.n; i += 3) { const [x, y] = tf(T.px[i % T.n], T.py[i % T.n]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath();
  g.strokeStyle = '#e8ebf0'; g.lineWidth = 3.5; g.stroke();
  const [sx, sy] = tf(T.px[0], T.py[0]); g.fillStyle = '#ffd21f'; g.fillRect(sx - 4, sy - 4, 8, 8);
}

applyRoster(store.get('roster', null));
window.App = App; window.FFB = FFB; window.Setup = Setup; window.Weekend = Weekend; window.SETUP_STD = SETUP_STD; window.roadZ = roadZ; window.roadAt = roadAt; window.trackDistance = trackDistance; window.Hud = Hud; window.Replay = Replay; window.Tilt = Tilt; window.HDRI_BUF = HDRI_BUF; window.Pads = Pads; window.Radio = Radio; window.Weekend = Weekend; window.GFX = GFX; window.Career = Career; window.CareerGoals = CareerGoals; window.Champ = Champ; window.Ach = Ach; window.ACH = ACH; window.Podium = Podium; window.MouseWheel = MouseWheel; window.THREE = THREE; window.TEAMS = TEAMS; window.teamStats = teamStats; window.SIM = { AIDriver, Race, Car, TRACKS, settings, COMPOUNDS }; window.collideCarsT = collideCars; window.Menu = Menu; window.AUDIO = { AudioEngine }; window.Net = Net; window.PitCrew = PitCrew; window.Crowd = Crowd;
(document.fonts && document.fonts.load ? Promise.race([Promise.all(['800 40px "Saira Condensed"', '700 20px "Saira Condensed"'].map((f) => document.fonts.load(f))), new Promise((r) => setTimeout(r, 1500))]) : Promise.resolve()).catch(() => {}).then(() => Promise.race([Promise.all([loadModels(), preloadHDRI()]), new Promise((r) => setTimeout(r, 8000))])).then(() => App.init());
