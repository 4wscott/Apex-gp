// ==== Crowd: where the grandstands are (the crowd noise rises near them), and the per-frame scenery distance check ====
// The fans are painted on the stands (crowdMaterial in gfx.js): every figure bobs and waves, more when cars pass and at the
// start. (The 3D fans, thousands of animated figures, were taken out: most of the scene's triangles, for little to see.)
const Crowd = {
  spots: [], list: [],
  meshes() { return this.list; }, // (none now; the mirrors and the reflection used to leave them out)
  // a stand's position for the crowd noise
  addSpot(obj) { obj.updateMatrixWorld(true); this.spots.push(new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld)); },
  // per frame. The painted crowd: always a little movement, jumping when cars are close to yours, at the start and at the
  // finish (in the menu: gently)
  update(dt, race, P) {
    this.lod();
    const M = GFX.crowdMat; if (!M) return;
    const u = M.userData; u.time.value += dt;
    const near = !race || !P ? false : race.cars.some((c) => (c.x - P.x) ** 2 + (c.y - P.y) ** 2 < 900 && c !== P) || race.phase !== 'green' || race.greenT < 8 || P.finished;
    u.excite.value += ((near ? 1 : 0.25) - u.excite.value) * Math.min(1, dt * 2);
  },
  // scenery cells with a draw distance (grass, faded out by 70 m) are hidden beyond it
  lod() {
    if (typeof App === 'undefined' || !App.camera) return;
    TreeLod.update(App.camera, App.renderer.domElement.height);
    const e = App.camera.matrixWorld.elements, cx = e[12], cy = e[13], cz = e[14];
    for (const m of GFX.farCells || []) {
      if (!m.userData.c) { m.updateWorldMatrix(true, false); m.userData.c = m.boundingSphere.center.clone().applyMatrix4(m.matrixWorld); m.userData.r = m.boundingSphere.radius; }
      const c = m.userData.c, lim = m.userData.far + m.userData.r; m.visible = (c.x - cx) ** 2 + (c.y - cy) ** 2 + (c.z - cz) ** 2 < lim * lim;
    }
  },
  // crowd noise level for the audio engine: rises near the stands and at the start / finish
  noise(race, P) {
    let near = 0; for (const s of this.spots) near = Math.max(near, 1 - Math.min(1, Math.hypot(s.x - P.x, s.z + P.y) / 160));
    return (race.phase !== 'green' || race.greenT < 5 ? 0.09 : 0.015) + near * 0.1 + (P.finished ? 0.08 : 0);
  },
};
