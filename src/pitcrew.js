// ==== Pit crew: fourteen people per stop, posed with simple two-bone IK and choreographed to the stop timer ======
// Box frame: origin at the painted box centre, +x along the pit lane (direction of travel), +z toward the
// garages. The car stops with its centre on the origin facing +x; its right-hand wheels are on the +z side.
// Each person is ONE skinned mesh (the model's suit top, trousers, boots, helmet and gloves merged, reading a small
// per-team texture atlas), so a person costs one draw call and one skeleton instead of five, and is only re-posed
// when the pose actually changes.
const CREW_ROLES = (() => {
  const r = [];
  for (const [wx, sz, tag] of [[1.7, 1, 'FR'], [1.7, -1, 'FL'], [-1.7, 1, 'RR'], [-1.7, -1, 'RL']]) {
    // at each wheel: the gun, the man who pulls the old wheel off and carries it away, and the man with the new one
    r.push({ role: 'gun', wheel: tag, wx, sz, x: wx, z: sz * 1.32, face: -sz });
    r.push({ role: 'off', wheel: tag, wx, sz, x: wx - 0.2, z: sz * 1.95, face: -sz });
    r.push({ role: 'on', wheel: tag, wx, sz, x: wx + 0.55, z: sz * 2.05, face: -sz });
  }
  r.push({ role: 'jackF', x: 3.55, z: 0, face: 'back' }, { role: 'jackR', x: -3.35, z: 0, face: 'fwd' });
  return r;
})();
// poses that do not change from frame to frame (one object each, so an unchanged pose is recognised and skipped)
const PC_FEET = [[0.11, 0.08, 0.02], [-0.11, 0.08, 0.02]];
const PC_POSE = {
  stand: { feet: PC_FEET },
  carry: { feet: PC_FEET, lean: 0.12, hands: [[0.24, 0.78, 0.36], [-0.24, 0.78, 0.36]] },
  // kneeling at the wheel, gun on the nut (knee directions in the person's own frame: front knee up, back knee down)
  gun: { drop: 0.42, lean: 0.12, feet: [[0.14, 0.06, 0.38], [-0.14, 0.05, -0.42]], knees: [[0, 1, 1], [0, -0.2, 1]], hands: [[0.09, 0.48, 0.36], [-0.07, 0.44, 0.3]] },
};
for (const [k, pull] of [['jackRest', 0], ['jackPull', 0.25]]) PC_POSE[k] = { lean: 0.18 + pull * 0.4, feet: [[0.14, 0.08, 0.1 - pull], [-0.14, 0.08, -0.3 - pull]], hands: [[0.12, 0.92, 0.42 - pull], [-0.12, 0.92, 0.42 - pull]] };
// texture atlas: suit top | trousers on the first row, boots | helmet colour over glove colour on the second
const PC_W = 512, PC_C = 256, PC_PAD = 4, PC_IN = PC_C - 2 * PC_PAD;
const PC_CELL = {
  Wolf3D_Outfit_Top: { x: 0, y: 0, r: 0.85 }, Wolf3D_Outfit_Bottom: { x: 256, y: 0, r: 0.88 }, Wolf3D_Outfit_Footwear: { x: 0, y: 256, r: 0.5 },
  Wolf3D_Headwear: { solid: [384, 320], r: 0.3 }, Wolf3D_Body: { solid: [384, 448], r: 0.9 },
};
const PCV = {}; // scratch vectors, made on first use
function pcTmp() {
  if (PCV.a) return PCV;
  for (const k of ['a', 'b', 'c', 'S', 'E0', 'H0', 'E', 'T', 'n', 'pl', 'tg', 'kp', 'fwd', 'up', 'side', 'elb', 'elb2', 'nk', 'w', 'home', 'pos', 'at', 'hm', 'f2', 'hub', 'cen']) PCV[k] = new THREE.Vector3();
  for (const k of ['q1', 'q2', 'q3']) PCV[k] = new THREE.Quaternion();
  PCV.m = new THREE.Matrix4(); PCV.fr = new THREE.Frustum(); PCV.sph = new THREE.Sphere(); PCV.s = new THREE.Vector3();
  return PCV;
}
// world matrix of one object from its (already up to date) parent: no walk up or down the tree
function pcFw(o) { o.matrix.compose(o.position, o.quaternion, o.scale); o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix); }
// turn a bone so the point `from` (world) swings onto `to`; parent's world matrix must be current
function pcAim(bone, from, to) {
  const V = PCV;
  V.a.setFromMatrixPosition(bone.matrixWorld); V.b.copy(from).sub(V.a).normalize(); V.c.copy(to).sub(V.a).normalize();
  V.q1.setFromUnitVectors(V.b, V.c); bone.parent.matrixWorld.decompose(V.s, V.q3, V.w);
  V.q2.copy(V.q3).multiply(bone.quaternion); // the bone's world rotation
  bone.quaternion.copy(V.q3.invert().multiply(V.q1.multiply(V.q2))); pcFw(bone);
}
const pcSm = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const PitCrew = {
  crews: [], props: null, kits: {}, tpl: undefined,
  reset(scene) { this.crews.forEach((c) => scene.remove(c.root)); this.crews = []; this.scene = scene; },
  // shared prop geometry
  makeProps() {
    if (this.props) return this.props;
    const G2 = GFX.geo, mats = GFX.mats;
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.6, metalness: 0.3 }), alu = new THREE.MeshStandardMaterial({ color: 0xb8bec6, roughness: 0.3, metalness: 0.9 });
    // wheel gun: team-coloured body, silver socket on the front, and the dark parts (pistol grip, side handle and the air
    // hose trailing back) as one mesh
    const gunDark = mergeGeometries([
      new THREE.BoxGeometry(0.05, 0.16, 0.06).translate(0, -0.12, -0.08),
      new THREE.CylinderGeometry(0.02, 0.02, 0.22, 8).rotateZ(Math.PI / 2).translate(0, 0.02, 0.05),
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[0, -0.15, -0.12], [0, -0.45, -0.3], [0, -0.55, -0.9], [0, -0.58, -1.6]].map((p) => new THREE.Vector3(...p))), 16, 0.018, 6),
    ], false);
    const gunBody = new THREE.CylinderGeometry(0.075, 0.085, 0.34, 16).rotateX(Math.PI / 2), gunSocket = new THREE.CylinderGeometry(0.05, 0.05, 0.12, 12).rotateX(Math.PI / 2).translate(0, 0, 0.22);
    const gun = (col) => { const g = new THREE.Group();
      g.add(new THREE.Mesh(gunBody, new THREE.MeshStandardMaterial({ color: col, roughness: 0.3, metalness: 0.6 })), new THREE.Mesh(gunSocket, alu), new THREE.Mesh(gunDark, dark));
      return g; };
    // jack: team-coloured bar, dark foot and wheel (one mesh)
    const jackBar = new THREE.BoxGeometry(0.06, 0.06, 1.5).translate(0, 0, 0.75);
    const jackDark = mergeGeometries([new THREE.BoxGeometry(0.5, 0.12, 0.25).translate(0, -0.02, 1.55), new THREE.CylinderGeometry(0.08, 0.08, 0.6, 10).rotateZ(Math.PI / 2).translate(0, -0.05, 1.45)], false);
    const jack = (col) => { const g = new THREE.Group(); g.add(new THREE.Mesh(jackBar, new THREE.MeshStandardMaterial({ color: col, roughness: 0.4 })), new THREE.Mesh(jackDark, dark)); return g; };
    const tyre = (front, compound) => { const g = new THREE.Group(); g.add(new THREE.Mesh(front ? G2.tyreF : G2.tyreR, mats.tyre[compound] || mats.tyre.M)); g.add(new THREE.Mesh(front ? G2.rimF : G2.rimR, mats.rim)); return g; };
    return (this.props = { gun, jack, tyre });
  },
  // the crew model with its five skinned parts merged into one (null if the model cannot be merged: then each person
  // keeps the separate parts)
  template() {
    if (this.tpl !== undefined) return this.tpl;
    this.tpl = null;
    try {
      const src = GFX.models.crew, parts = []; src.traverse((o) => { if (o.isSkinnedMesh) parts.push(o); });
      const m0 = parts[0];
      if (!m0 || parts.some((o) => !PC_CELL[o.material.name] || o.skeleton !== m0.skeleton || o.parent !== m0.parent || !o.bindMatrix.equals(m0.bindMatrix) || !o.matrix.equals(m0.matrix) || !o.geometry.index)) return null;
      const plain = (a) => { // a plain (not interleaved) copy of an attribute
        const n = a.count, k = a.itemSize, Arr = (a.isInterleavedBufferAttribute ? a.data.array : a.array).constructor, out = new THREE.BufferAttribute(new Arr(n * k), k, a.normalized);
        for (let i = 0; i < n; i++) { out.setX(i, a.getX(i)); if (k > 1) out.setY(i, a.getY(i)); if (k > 2) out.setZ(i, a.getZ(i)); if (k > 3) out.setW(i, a.getW(i)); }
        return out;
      };
      const geos = parts.map((o) => {
        const s = o.geometry, g = new THREE.BufferGeometry(), cell = PC_CELL[o.material.name], uv = s.attributes.uv, n = uv.count, U = new Float32Array(n * 2);
        g.setIndex(s.index.clone());
        for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(name, plain(s.attributes[name]));
        for (let i = 0; i < n; i++) {
          if (cell.solid) { U[i * 2] = cell.solid[0] / PC_W; U[i * 2 + 1] = cell.solid[1] / PC_W; }
          else { U[i * 2] = (cell.x + PC_PAD + uv.getX(i) * PC_IN) / PC_W; U[i * 2 + 1] = (cell.y + PC_PAD + uv.getY(i) * PC_IN) / PC_W; }
        }
        g.setAttribute('uv', new THREE.BufferAttribute(U, 2));
        return g;
      });
      const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
      if (!merged) return null;
      const tpl = SkeletonUtils.clone(src), tparts = []; tpl.traverse((o) => { if (o.isSkinnedMesh) tparts.push(o); });
      const keep = tparts[0]; tparts.slice(1).forEach((o) => o.parent.remove(o));
      keep.geometry = merged; keep.name = 'crewPerson'; keep.frustumCulled = false; keep.castShadow = true; keep.receiveShadow = false;
      this.tpl = tpl;
    } catch (e) { this.tpl = null; }
    return this.tpl;
  },
  // one material per team: the atlas (team suit, boots, helmet and glove colours) and a matching roughness map
  // (glossy helmet, matt suit)
  kit(team) {
    if (this.kits[team.id]) return this.kits[team.id];
    const src = {}; GFX.models.crew.traverse((o) => { if (o.isSkinnedMesh) src[o.material.name] = o.material; });
    const cv = document.createElement('canvas'); cv.width = cv.height = PC_W; const g = cv.getContext('2d');
    const put = (img, cell) => { g.drawImage(img, cell.x, cell.y, PC_C, PC_C); g.drawImage(img, cell.x + PC_PAD, cell.y + PC_PAD, PC_IN, PC_IN); }; // the stretched copy under it fills the gutter
    for (const n of ['Wolf3D_Outfit_Top', 'Wolf3D_Outfit_Bottom']) put(suitFromModel(src[n].map.image, team, n).image, PC_CELL[n]);
    if (src.Wolf3D_Outfit_Footwear.map) put(src.Wolf3D_Outfit_Footwear.map.image, PC_CELL.Wolf3D_Outfit_Footwear);
    else { g.fillStyle = '#202227'; g.fillRect(0, 256, 256, 256); }
    g.fillStyle = team.c1; g.fillRect(256, 256, 256, 128); g.fillStyle = '#1b1d22'; g.fillRect(256, 384, 256, 128);
    const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.flipY = false; map.anisotropy = 2;
    if (!this.rough) {
      const rc = document.createElement('canvas'); rc.width = rc.height = 16; const r = rc.getContext('2d');
      const v = (x) => { const b = Math.round(x * 255); return `rgb(${b},${b},${b})`; };
      r.fillStyle = v(PC_CELL.Wolf3D_Outfit_Top.r); r.fillRect(0, 0, 8, 8); r.fillStyle = v(PC_CELL.Wolf3D_Outfit_Bottom.r); r.fillRect(8, 0, 8, 8);
      r.fillStyle = v(PC_CELL.Wolf3D_Outfit_Footwear.r); r.fillRect(0, 8, 8, 8); r.fillStyle = v(PC_CELL.Wolf3D_Headwear.r); r.fillRect(8, 8, 8, 4); r.fillStyle = v(PC_CELL.Wolf3D_Body.r); r.fillRect(8, 12, 8, 4);
      const t = new THREE.CanvasTexture(rc); t.flipY = false; t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
      this.rough = t;
    }
    const mat = new THREE.MeshStandardMaterial({ map, roughnessMap: this.rough, roughness: 1, metalness: 0 });
    return (this.kits[team.id] = { map, mat });
  },
  makePerson(team, helmetCol) {
    const tpl = this.template();
    const av = SkeletonUtils.clone(tpl || GFX.models.crew), holder = new THREE.Group(); holder.add(av);
    const bones = {}; av.traverse((o) => { if (o.isBone) bones[o.name.replace(/_\d+$/, '')] = o; });
    if (tpl) av.traverse((o) => { if (o.isSkinnedMesh) o.material = this.kit(team).mat; });
    else av.traverse((o) => { // the model as it comes: five parts, each with its own material
      if (!o.isSkinnedMesh) return; o.frustumCulled = false; o.castShadow = true;
      const n = o.material.name;
      if (n === 'Wolf3D_Outfit_Top' || n === 'Wolf3D_Outfit_Bottom') o.material = new THREE.MeshStandardMaterial({ map: suitFromModel(o.material.map.image, team, n), roughness: 0.85 });
      else if (n === 'Wolf3D_Headwear') o.material = new THREE.MeshPhysicalMaterial({ color: helmetCol, roughness: 0.25, clearcoat: 1 });
      else if (n === 'Wolf3D_Body') o.material = new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.8 });
      else o.material = o.material.clone();
    });
    av.updateMatrixWorld(true);
    const rest = {}; for (const k in bones) rest[k] = bones[k].quaternion.clone();
    // the nodes between the person and the hips, and each limb's bones from the hips down: only these are brought up to
    // date while posing
    const path = []; for (let o = bones.Hips.parent; o && o !== holder; o = o.parent) path.unshift(o);
    const chain = (end) => { const c = []; for (let o = bones[end]; o && o !== bones.Hips; o = o.parent) c.unshift(o); return c; };
    const ch = { LF: chain('LeftFoot'), RF: chain('RightFoot'), LH: chain('LeftHand'), RH: chain('RightHand'), N: chain('Neck') };
    return { holder, av, bones, rest, hip0: bones.Hips.position.clone(), path, ch, hl: new THREE.Vector3() };
  },
  // a crew is created on demand for a team's stop and walks back into the garage afterwards
  get(car) {
    let c = this.crews.find((k) => k.car === car);
    if (c) return c;
    if (!GFX.models || !GFX.models.crew || !GFX.pit) return null;
    c = this.crews.find((k) => !k.car && k.team === car.team) || null;
    if (!c) {
      if (this.crews.length >= (settings.quality === 0 ? 1 : 2)) {
        c = this.crews.find((k) => !k.car); if (!c) return null;
        this.scene.remove(c.root); this.crews.splice(this.crews.indexOf(c), 1);
        const K = this.kits[c.team.id]; if (K && c.team !== this.mine && !this.crews.some((k) => k.team === c.team)) K.map.dispose(); // its atlas leaves the graphics memory (it is uploaded again if that team stops near the camera later)
      }
      c = this.build(car.team); this.crews.push(c);
    }
    c.car = car; c.t = 0; c.walk = 0; return c;
  },
  // the player's own crew, made (and its shaders compiled) while the race loads instead of in the middle of the race
  prewarm(team, renderer, camera, scene) {
    this.mine = team;
    if (!GFX.models || !GFX.models.crew || !GFX.pit || this.crews.length) return;
    const c = this.build(team); this.crews.push(c); c.root.visible = false;
    try { renderer.compile(c.root, camera, scene); } catch (e) { /* compiled on first sight instead */ }
  },
  build(team) {
    const root = new THREE.Group(), pr = this.makeProps(), people = [];
    CREW_ROLES.forEach((R) => {
      const p = this.makePerson(team, team.c1);
      p.R = R; root.add(p.holder); people.push(p);
      if (R.role === 'gun') { p.prop = pr.gun(lum(team.c2) > 0.3 ? team.c2 : '#c9ced6'); root.add(p.prop); }
      if (R.role === 'jackF' || R.role === 'jackR') { p.prop = pr.jack(team.c1); root.add(p.prop); }
      if (R.role === 'off' || R.role === 'on') { p.prop = pr.tyre(R.wx > 0, 'M'); p.prop.visible = false; root.add(p.prop); }
    });
    this.scene.add(root);
    return { root, people, team, car: null, t: 0 };
  },
  // ---- posing ---------------------------------------------------------------------------------
  // local (holder) point -> world (a scratch vector: use it before the next call)
  L(p, x, y, z) { return PCV.tg.set(x, y, z).applyMatrix4(p.holder.matrixWorld); },
  // two-bone IK: a (upper) - b (lower) - c (end) reaches `target`, the middle joint bending toward `pole`;
  // ch is the limb's bone chain from the hips, brought up to date below each bone that turns
  ik(ch, a, b, c, target, pole) {
    const V = PCV;
    V.S.setFromMatrixPosition(a.matrixWorld); V.E0.setFromMatrixPosition(b.matrixWorld); V.H0.setFromMatrixPosition(c.matrixWorld);
    const la = V.S.distanceTo(V.E0), lb = V.E0.distanceTo(V.H0), d = Math.max(1e-4, Math.min(V.S.distanceTo(target), (la + lb) * 0.999));
    V.n.copy(target).sub(V.S).normalize();
    const x = (la * la - lb * lb + d * d) / (2 * d), h = Math.sqrt(Math.max(0, la * la - x * x));
    V.pl.copy(pole).addScaledVector(V.n, -pole.dot(V.n)).normalize();
    V.E.copy(V.S).addScaledVector(V.n, x).addScaledVector(V.pl, h); V.T.copy(V.S).addScaledVector(V.n, d);
    pcAim(a, V.E0, V.E); for (let i = ch.indexOf(a) + 1; i < ch.length; i++) pcFw(ch[i]);
    V.H0.setFromMatrixPosition(c.matrixWorld); pcAim(b, V.H0, V.T); for (let i = ch.indexOf(b) + 1; i < ch.length; i++) pcFw(ch[i]);
  },
  // pose: hip height drop, torso lean (neck target), hands and feet targets, all in holder space
  pose(p, o) {
    const B = p.bones, V = pcTmp(), ch = p.ch;
    for (const k in p.rest) B[k].quaternion.copy(p.rest[k]);
    B.Hips.position.copy(p.hip0);
    p.holder.updateWorldMatrix(true, false);
    for (const n of p.path) pcFw(n);
    pcFw(B.Hips);
    if (o.drop) { // lower the hips in world space (the rig's hip parent is rotated, z-up)
      V.w.setFromMatrixPosition(B.Hips.matrixWorld); V.w.y -= o.drop; B.Hips.position.copy(B.Hips.parent.worldToLocal(V.w)); pcFw(B.Hips);
    }
    V.fwd.set(0, 0, 1).transformDirection(p.holder.matrixWorld);
    V.up.set(0, 1, 0); V.side.crossVectors(V.up, V.fwd).normalize(); // +side = person's left
    for (const b of ch.N) pcFw(b);
    if (o.lean) { V.nk.setFromMatrixPosition(B.Neck.matrixWorld); V.E.copy(V.nk).addScaledVector(V.fwd, o.lean).addScaledVector(V.up, -o.lean * 0.4); pcAim(B.Spine, V.nk, V.E); }
    const foot = o.feet || PC_FEET, kn = o.knees;
    for (const [i, c, up, mid, end] of [[0, ch.LF, 'LeftUpLeg', 'LeftLeg', 'LeftFoot'], [1, ch.RF, 'RightUpLeg', 'RightLeg', 'RightFoot']]) {
      for (const b of c) pcFw(b);
      const pole = kn ? V.kp.set(kn[i][0], kn[i][1], kn[i][2]).transformDirection(p.holder.matrixWorld) : V.fwd;
      this.ik(c, B[up], B[mid], B[end], this.L(p, ...foot[i]), pole);
    }
    const hands = o.hands || [[0.2, 0.82, 0.05], [-0.2, 0.82, 0.05]];
    V.elb.copy(V.side).multiplyScalar(0.6).addScaledVector(V.up, -1); V.elb2.copy(V.elb).addScaledVector(V.side, -1.2);
    for (const [i, c, up, mid, end, pole] of [[0, ch.LH, 'LeftArm', 'LeftForeArm', 'LeftHand', V.elb], [1, ch.RH, 'RightArm', 'RightForeArm', 'RightHand', V.elb2]]) {
      for (const b of c) pcFw(b);
      this.ik(c, B[up], B[mid], B[end], this.L(p, ...hands[i]), pole);
    }
  },
  handsMid(p, out = new THREE.Vector3()) { pcTmp(); out.setFromMatrixPosition(p.bones.LeftHand.matrixWorld); PCV.w.setFromMatrixPosition(p.bones.RightHand.matrixWorld); return out.add(PCV.w).multiplyScalar(0.5); },
  // is the box (a sphere round it) in the camera's view?
  inView(cam, at) {
    const V = pcTmp(); V.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); V.fr.setFromProjectionMatrix(V.m);
    V.sph.center.copy(at); V.sph.center.y += 1; V.sph.radius = 9; return V.fr.intersectsSphere(V.sph);
  },
  // ---- per-frame update ------------------------------------------------------------------------
  update(dt, race, audio, camPos, cam) {
    if (!GFX.pit || !GFX.models || !GFX.models.crew) return;
    const P = GFX.pit; pcTmp();
    // crews for cars heading for or sitting in their box (near the camera)
    for (const c of race.cars) {
      if (!c.pit || c.pit.phase === 'net') continue;
      const q = c.pit;
      if ((q.phase === 'in' && q.box - q.s < 160) || q.phase === 'queue' || q.phase === 'stop' || (q.phase === 'out' && q.s < q.box + 25))
        if (camPos.distanceTo(P.at(q.box, P.P.workDist, 0)) < 260) this.get(c);
    }
    for (const C of this.crews) {
      const car = C.car; if (!car) { C.root.visible = false; continue; }
      const q = car.pit, box = q ? q.box : C.box;
      C.box = box;
      const o = P.at(box, P.P.workDist, 0); C.root.position.copy(o); C.root.rotation.y = P.hd(box);
      // timeline: walk out while the car approaches, service, walk back after it leaves
      const ph = q ? q.phase : 'gone', st = q && q.phase === 'stop' ? q.t : ph === 'out' ? 99 : -1, S = q ? q.service : 3;
      const ready = ph === 'gone' ? Math.max(0, (C.ready || 1) - dt / 3) : Math.min(1, (C.ready || 0) + dt / 2.5); C.ready = ready;
      if (ph === 'gone' && ready <= 0) { C.car = null; C.root.visible = false; continue; }
      const lift = st < 0 ? 0 : st < 0.25 ? st / 0.25 : st < S - 0.35 ? 1 : st < S - 0.12 ? 1 - (st - (S - 0.35)) / 0.23 : 0;
      const m = car.mesh;
      if (m) {
        // car on the jacks, wheels off and on
        if (q && (q.phase === 'stop')) m.grp.position.y = 0.055 * lift;
        const off = st > 0.5 && st < S - 0.95, fitted = st >= S - 0.95;
        m.wheels.forEach((w) => (w.visible = !off));
        if (fitted && !C.fitted) { C.fitted = true; this.setTyres(m, q.compound); }
        if (st < 0) C.fitted = false;
        // gun sounds
        const dc = camPos.distanceTo(o);
        if (audio && dc < 120) {
          const vol = Math.max(0.15, 1 - dc / 120);
          if (st > 0.32 && !C.g1) { C.g1 = true; audio.wheelGun(vol); } if (st > S - 0.75 && !C.g2) { C.g2 = true; audio.wheelGun(vol); }
          if (st < 0) C.g1 = C.g2 = false;
        }
      }
      // the wheels in the crew's hands: the old compound coming off, the new one going on
      if (q && !C.propsFor && (q.phase === 'in' || q.phase === 'queue' || q.phase === 'stop')) {
        C.propsFor = true;
        for (const p of C.people) if (p.R.role === 'off' || p.R.role === 'on') p.prop.traverse((x) => { if (x.isMesh && (x.geometry === GFX.geo.tyreF || x.geometry === GFX.geo.tyreR)) x.material = GFX.mats.tyre[p.R.role === 'off' ? car.compound : q.compound] || GFX.mats.tyre.M; });
      }
      if (!q) C.propsFor = false;
      // release light
      const L = P.lights[TEAMS.indexOf(C.team)];
      if (L) { const green = q && (q.phase === 'out' || st > S - 0.08) && (!q || q.s < box + 8); L.red.emissiveIntensity = st >= 0 && !green ? 5 : 0; L.green.emissiveIntensity = green ? 6 : 0; }
      // the people: only when the box is in view (the timeline above still runs, so nothing jumps when it comes back)
      const vis = !cam || car === race.player || this.inView(cam, o); C.root.visible = vis; // (the player's own crew always: the camera cuts to the box)
      if (!vis) continue;
      C.root.updateWorldMatrix(true, false); // the root alone: each person below updates only what it needs
      for (const p of C.people) this.place(p, C, st, S, ready, q, dt);
    }
  },
  setTyres(m, compound) {
    m.wheels.forEach((w) => w.traverse((o) => { if (o.isMesh && (o.geometry === GFX.geo.tyreF || o.geometry === GFX.geo.tyreR)) o.material = GFX.mats.tyre[compound] || GFX.mats.tyre.M; }));
  },
  place(p, C, st, S, ready, q, dt) {
    const R = p.R, V = PCV;
    // stand-by spot in front of the garage -> working position
    const home = V.home.set(R.x * 0.6, 0, 4.2 + (R.z > 0 ? 0.6 : 1.4) + Math.abs(R.x) * 0.05);
    const pos = V.pos.set(R.x, 0, R.z);
    // wheel men: the off-man pulls the old wheel and carries it away, the on-man brings the new one in and fits it
    let carry = false;
    if (R.role === 'off' && st > 0.45) { const k = pcSm((st - 0.45) / 0.55); pos.set(R.wx - 0.2 - 0.9 * k, 0, R.sz * (1.95 + 1.3 * k)); carry = true; }
    if (R.role === 'on') { if (st < 0.6) carry = true; else if (st < S - 0.95) { const k = pcSm((st - 0.6) / 0.6); pos.set(R.wx + 0.55 - 0.45 * k, 0, R.sz * (2.05 - 0.45 * k)); carry = true; } else { const k = pcSm((st - (S - 0.95)) / 0.4); pos.set(R.wx + 0.1 + 0.6 * k, 0, R.sz * (1.6 + 0.7 * k)); } }
    const at = V.at.copy(home).lerp(pos, pcSm(ready));
    // facing: toward the car (wheel men) / along the lane (jacks)
    let yaw = R.face === 'back' ? -Math.PI / 2 : R.face === 'fwd' ? Math.PI / 2 : R.face > 0 ? 0 : Math.PI;
    if (ready < 0.98) yaw = Math.atan2(pos.x - home.x, pos.z - home.z) * (1 - pcSm(ready)) + yaw * pcSm(ready); // walking out
    p.holder.position.copy(at); p.holder.rotation.y = yaw; p.holder.updateMatrix(); p.holder.matrixWorld.multiplyMatrices(C.root.matrixWorld, p.holder.matrix);
    // walk cycle while moving between spots
    const moving = ready > 0.02 && ready < 0.98 || (R.role === 'off' && st > 0.45 && st < 1.0) || (R.role === 'on' && st > 0.6 && st < S - 0.95);
    p.ph = (p.ph || Math.random() * 6) + dt * 9;
    let o;
    if (R.role === 'gun' && ready > 0.9) o = PC_POSE.gun;
    else if (R.role === 'jackF' || R.role === 'jackR') o = st >= 0 && st < S - 0.2 ? PC_POSE.jackPull : PC_POSE.jackRest;
    else if (moving) {
      const sw = Math.sin(p.ph) * 0.22, feet = [[0.11, 0.08 + Math.max(0, sw) * 0.25, 0.02 + sw], [-0.11, 0.08 + Math.max(0, -sw) * 0.25, 0.02 - sw]];
      o = carry ? { feet, lean: 0.12, hands: PC_POSE.carry.hands } : { feet };
    } else o = carry ? PC_POSE.carry : PC_POSE.stand;
    // the bones keep their pose while it does not change: the hands are then found from the person's frame
    const hm = V.hm;
    if (o !== p.lastO) {
      this.pose(p, o); p.lastO = o; // a walking pose is a new object every frame, so it never matches
      this.handsMid(p, hm); p.hl.copy(hm).applyMatrix4(V.m.copy(p.holder.matrixWorld).invert());
    } else hm.copy(p.hl).applyMatrix4(p.holder.matrixWorld);
    // props follow the hands (they hang off the crew's root, so world positions are brought into its frame)
    if (p.prop) {
      const pr = p.prop;
      if (R.role === 'gun') { pr.position.copy(C.root.worldToLocal(V.w.copy(hm))); pr.updateWorldMatrix(false, false); pr.lookAt(C.root.localToWorld(V.hub.set(R.wx * 1.08, 0.37, R.sz * 0.82))); pr.visible = ready > 0.9; }
      else if (R.role === 'jackF' || R.role === 'jackR') { pr.position.copy(C.root.worldToLocal(V.w.copy(hm))); pr.updateWorldMatrix(false, false); pr.lookAt(C.root.localToWorld(V.hub.set(R.role === 'jackF' ? 2.85 : -2.6, 0.12 + (st >= 0 && st < S - 0.2 ? 0.05 : 0), 0))); pr.visible = true; }
      else {
        pr.visible = carry;
        if (carry) {
          V.f2.set(0, 0, 1).transformDirection(p.holder.matrixWorld);
          C.root.worldToLocal(V.w.copy(hm).addScaledVector(V.f2, 0.12)); V.w.y = Math.max(0.36, V.w.y - 0.05); // the root's frame: y is height above the box
          pr.position.copy(V.w); pr.rotation.set(0, R.sz < 0 ? Math.PI : 0, 0);
        }
      }
    }
  },
};
