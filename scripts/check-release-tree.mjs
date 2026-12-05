import assert from 'node:assert/strict';
import {readFileSync,readdirSync,lstatSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const forbiddenDirs=new Set(['node_modules','dist','coverage','.vscode','.idea','playwright-report','test-results']);
const forbiddenFiles=/\.(?:pem|key|pfx|p12|crt|dump|sqlite3?|db|log|zip|bak)$|\.sql\.gz$/i;
const rules=[
 ['Google API key',/AIza[A-Za-z0-9_-]{35}/],
 ['Telegram token',/\b\d{7,15}:[A-Za-z0-9_-]{35}\b/],
 ['GitHub token',/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
 ['Supabase secret',/\bsb_secret_[A-Za-z0-9_-]{20,}\b/],
 ['Resend key',/\bre_[A-Za-z0-9_-]{25,}\b/],
 ['Signed JWT',/\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{20,}\b/],
 ['Private key material',/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
];
let count=0;
function walk(dir){
 for(const ent of readdirSync(dir,{withFileTypes:true})){
  const p=join(dir,ent.name),name=relative(root,p);
  if(ent.name==='.git')continue; // history is separately scanned by Gitleaks
  if(ent.isDirectory()){
    assert.ok(!forbiddenDirs.has(ent.name),`Unexpected directory: ${name}`);walk(p);continue;
  }
  assert.ok(lstatSync(p).isFile(),`Not a regular file: ${name}`);
  assert.ok(!forbiddenFiles.test(ent.name),`Unexpected file: ${name}`);
  assert.ok(!/^\.env(?:$|\.)/.test(ent.name)||ent.name==='.env.example',`Unexpected environment file: ${name}`);
  count++;
  const b=readFileSync(p);if(b.includes(0))continue;
  const content=b.toString('utf8');
  for(const [label,pattern] of rules)assert.ok(!pattern.test(content),`${label}: ${name}`);
 }
}
walk(root);console.log(`PASS release-tree preflight: ${count} files; no forbidden artifacts or matches for selected secret formats`);
