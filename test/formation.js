// Formation lap (sim only): the field follows the pole car round, every car stops in its own grid box, then the normal
// start. Players: 'auto' (driven for them), a 'good' driver (the AI's own driving through the player's inputs), a
// 'racer' who drives at race pace (overtakes: warning, then a penalty), a 'stopper' who parks out on the lap.
//   node test/formation.js [track,track...]
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../src/data.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '../src/sim.js'), 'utf8');
const m = { exports: {} }; new Function('module', src)(m); const S = m.exports;
const tracks = (process.argv[2] || 'parco,silver,ardenne,riviera,serra,ile,sakhir,baia,nordhang,montealto,lakeside,lonestar').split(',');
let fails = 0; const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fails++; };
for (const id of tracks) {
  const spec = S.TRACKS.find((t) => t.id === id), T = S.buildTrack(spec);
  for (const who of ['auto', 'good', 'racer', 'stopper']) {
    const team = S.TEAMS[2], race = new S.Race(T, { mode: 'race', laps: 3, opponents: 15, team, driver: team.drivers[0], gridSlot: 7, formation: who === 'auto' ? 'auto' : 'drive', damage: 'real', assist: { tc: 2, abs: true, autoGear: true, stab: 1 } });
    const P = race.player, me = new S.AIDriver(P, 1, 99), dt = 1 / 120;
    let t = 0, hits = 0, maxErr = 0, msgs = [], temps = null, guidedAt = null;
    ok(race.phase === 'formation', `${id} ${who}: starts with a formation lap`);
    while (race.phase === 'formation' && t < 600) {
      let inp = { steer: 0, throttle: 0, brake: 0 };
      if (P.formIn || race.form.guide) { /* driven for the player now (and the test driver's own stuck rescue must not move the car) */ }
      else if (who === 'good') inp = me.control(dt, race.cars, race);
      else if (who === 'racer') { const save = race.phase; race.phase = 'green'; race.greenT = 99; inp = me.control(dt, race.cars, race); race.phase = save; } // full racing speed
      else if (who === 'stopper') inp = race.form.t < 25 ? me.control(dt, race.cars, race) : { steer: 0, throttle: 0, brake: 1 };
      race.step(dt, inp); t += dt;
      for (const c of race.cars) if ((c.impact || 0) > 2) hits++;
      if (race.form && race.form.guide && guidedAt === null && who !== 'auto') guidedAt = race.formRem(P);
      for (const e of race.events.splice(0)) if (e.type === 'msg' && e.car === P) msgs.push(e.text);
      if (race.form && race.form.readyT > 0 && !temps) {
        temps = race.cars.map((c) => (c.tempF + c.tempR) / 2);
        for (const c of race.cars) if (!c.dnf) maxErr = Math.max(maxErr, Math.hypot(race.formRem(c), c.d - c.box.d));
      }
    }
    const timedOut = !temps;
    const placed = race.cars.every((c) => c.dnf || (Math.abs(c.dist - c.box.dist) < 0.05 && Math.abs(c.vx) < 0.05));
    const avgT = temps ? temps.reduce((a, b) => a + b, 0) / temps.length : NaN;
    console.log(`     ${id} ${who}: ${t.toFixed(0)} s, ${timedOut ? 'TIMED OUT' : 'all in their boxes'}, worst box error ${maxErr.toFixed(2)} m, contacts ${hits}, tyres ${avgT.toFixed(0)}°C, dnf ${race.cars.filter((c) => c.dnf).length}${guidedAt !== null ? `, lined up for the player from ${guidedAt.toFixed(0)} m` : ''}${msgs.length ? ' | ' + msgs.join(' | ') : ''}`);
    ok(race.phase === 'grid' && placed, `${id} ${who}: field on the grid after the formation lap`);
    if (who === 'auto' || who === 'good') { ok(!timedOut && maxErr < 1.6, `${id} ${who}: every car stopped in its own box`); ok(hits === 0, `${id} ${who}: no contact`); }
    if (who === 'racer') ok(msgs.some((x) => /No overtaking/.test(x)), `${id} racer: told not to overtake`);
    if (who === 'stopper') ok(!timedOut && msgs.some((x) => /Moved to your grid slot/.test(x)), `${id} stopper: the field got round the stopped car, which was moved to its box`);
    // then the race starts as usual and the lap count is right
    const ais = race.ais; let n = 0; const drv = new S.AIDriver(P, 1, 7);
    while (race.phase !== 'green' && n < 120 * 20) { race.step(dt, { steer: 0, throttle: 0, brake: 1 }); n++; }
    for (let k = 0; k < 120 * 20; k++) race.step(dt, drv.control(dt, race.cars, race));
    ok(race.phase === 'green' && race.cars.every((c) => c.lap <= 1) && !P.jump, `${id} ${who}: then a normal start (lap ${P.lap}, P${race.standings().indexOf(P) + 1})`);
  }
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
