// Run: node tests/run-tests.js
const path = require('path');
const Core = require(path.join(__dirname, '..', 'skinport-deal-scanner.user.js'));
const { run } = require('./cases.js');

const results = run(Core);
let failed = 0;
for (const r of results) {
  if (r.ok) console.log('PASS ' + r.name);
  else { failed++; console.log('FAIL ' + r.name + '\n     ' + r.err); }
}
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exitCode = failed ? 1 : 0;
