// Adds a third, very light detail level ("far") of the race car to assets/car27.js: the shape a rival is drawn with once
// its details are smaller than a pixel (see addFarCar in src/gfx.js). Made from the "game" level already in that file, so
// the original model isn't needed. Usage: cd tools && npm ci && node prep_car_far.mjs
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, quantize, meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { MeshoptSimplifier } from 'meshoptimizer-simplifier';
import fs from 'fs';
const FILE = '../assets/car27.js', BUDGET = { paint: 1500, carbon: 1500, metal: 160, glass: 60, light: 24, light2: 24 };
await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const js = fs.readFileSync(FILE, 'utf8'), at = js.indexOf('const CAR27_DATA = '), DATA = JSON.parse(js.slice(at + 19).trim().replace(/;$/, ''));
const doc = await io.readBinary(Buffer.from(DATA.game.split(',')[1], 'base64')), counts = {};
for (const n of doc.getRoot().listNodes()) {
  const mesh = n.getMesh(); if (!mesh) continue; const M = n.getWorldMatrix(), sc = Math.cbrt(Math.abs(M[0] * (M[5] * M[10] - M[6] * M[9]) - M[4] * (M[1] * M[10] - M[2] * M[9]) + M[8] * (M[1] * M[6] - M[2] * M[5])));
  for (const p of mesh.listPrimitives()) {
    const cls = p.getMaterial().getName(), a = p.getAttribute('POSITION'), P = new Float32Array(a.getCount() * 3), e = []; for (let i = 0; i < a.getCount(); i++) P.set(a.getElement(i, e), i * 3);
    const I = new Uint32Array(p.getIndices().getArray()), target = Math.min(I.length, (BUDGET[cls] || 100) * 3), err = (cm) => cm / 100 / sc;
    // up to 3 cm off (well under a pixel where it is used); if open panels stop it early, freely, up to 6 cm
    let [o] = MeshoptSimplifier.simplify(I, P, 3, target, err(3), ['Prune', 'ErrorAbsolute']), how = 'exact';
    if (o.length > target * 1.25) { o = MeshoptSimplifier.simplifySloppy(o, P, 3, null, target, err(6) / MeshoptSimplifier.getScale(P, 3))[0]; how = 'free'; }
    const map = new Map(), keep = [], NI = new Uint16Array(o.length); o.forEach((v, k) => { let r = map.get(v); if (r === undefined) { r = keep.length; map.set(v, r); keep.push(v); } NI[k] = r; });
    const pos = new Float32Array(keep.length * 3); keep.forEach((v, k) => pos.set(P.subarray(v * 3, v * 3 + 3), k * 3));
    p.setIndices(doc.createAccessor().setType('SCALAR').setArray(NI)).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pos)); counts[cls] = I.length / 3 + ' -> ' + NI.length / 3 + ' (' + how + ')';
  }
}
await doc.transform(prune(), quantize({ quantizePosition: 14 }), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
const bin = Buffer.from(await io.writeBinary(doc)); DATA.far = 'data:model/gltf-binary;base64,' + bin.toString('base64');
fs.writeFileSync(FILE, js.slice(0, at) + 'const CAR27_DATA = ' + JSON.stringify(DATA) + ';\n'); console.log(counts, 'KB', (bin.length / 1024).toFixed(1));
