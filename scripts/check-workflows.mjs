import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('../workflows/', import.meta.url);
const expected = new Map([['01.json','LeadFlowIntake01'],['02.json','LeadFlowReview02'],['rag-telegram-review.json','LeadFlowRagRev03']]);
assert.deepEqual(readdirSync(dir).filter(name=>name.endsWith('.json')).sort(), [...expected.keys()].sort());
for(const [file,id] of expected){
  const w = JSON.parse(readFileSync(new URL(file, dir),'utf8'));
  assert.equal(w.id,id);
  assert.equal(w.active,false);
  assert.equal(Object.keys(w.pinData??{}).length,0);
  assert.ok(w.nodes.length>0);
  for(const node of w.nodes){
    assert.equal(Object.keys(node.credentials??{}).length,0,`${file}: credential reference`);
    if(node.type==='n8n-nodes-base.webhook') assert.equal(node.parameters.authentication,'headerAuth',`${file}: unprotected webhook`);
  }
  console.log(`PASS ${file}: inactive, no pinned data or credential references, authenticated HTTP triggers`);
}
