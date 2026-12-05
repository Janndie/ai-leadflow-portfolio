import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const root=new URL('../frontend/dist/',import.meta.url);
const files=readdirSync(root,{recursive:true}).map(String);
assert.ok(files.includes('index.html'));
assert.ok(files.some(f=>f.endsWith('.js')));
assert.ok(!files.some(f=>f.endsWith('.map')||/AdminRoutes|AdminKnowledge|LocalRagLeadForm/.test(f)), 'Unexpected private chunk or source map');
for(const f of files.filter(f=>/\.(?:js|html|css|json)$/.test(f))){
  const text=readFileSync(new URL(f,root),'utf8');
  assert.doesNotMatch(text,/release-canary\.example\.test|leadflow-release-canary|sb_secret_[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}/,`Unexpected private configuration in ${f}`);
}
const config=JSON.parse(readFileSync(new URL('../frontend/vercel.json',import.meta.url),'utf8'));
const csp=config.headers.find(h=>h.source==='/(.*)').headers.find(h=>h.key==='Content-Security-Policy').value;
for(const rule of ["connect-src 'none'","form-action 'none'","frame-ancestors 'none'","object-src 'none'"]) assert.ok(csp.split(';').map(s=>s.trim()).includes(rule));
assert.equal(config.buildCommand,'npm run build:demo');
console.log('PASS demo bundle: no private chunks, sourcemaps or injected canary; restrictive CSP');
