// Where the browser tests keep their working files: a local copy of three.js 0.160.0 (served in place of the CDN, so the
// tests run offline and the same every time) and the screenshots and numbers they write. Set APEX_TEST_DIR to choose the
// folder; by default it is apex-gp-test in the system's temporary folder. three.js is fetched from npm the first time.
const fs = require('fs'), path = require('path'), os = require('os'), { execSync } = require('child_process');
const DIR = path.resolve(process.env.APEX_TEST_DIR || path.join(os.tmpdir(), 'apex-gp-test')) + '/';
fs.mkdirSync(DIR, { recursive: true });
const THREE = DIR + 't160/package/';
if (!fs.existsSync(THREE + 'build/three.module.js')) {
  fs.mkdirSync(DIR + 't160', { recursive: true });
  const tgz = execSync('npm pack three@0.160.0 --silent', { cwd: DIR + 't160', encoding: 'utf8' }).trim().split('\n').pop();
  execSync(`tar -xzf ${JSON.stringify(tgz)}`, { cwd: DIR + 't160' }); fs.unlinkSync(DIR + 't160/' + tgz);
}
module.exports = { DIR, THREE };
