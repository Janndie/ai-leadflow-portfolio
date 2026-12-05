import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { PLAYGROUND_SQL } from "./rag-playground.js";

const rawUrl = process.env.LEADFLOW_RAG_TEST_DB_URL;
// This fixture intentionally tests actual checked-in retrieval SQL, not mocked ranking.
// A separate database avoids collisions with the original security test suite.
test("pgvector retrieval isolates approved current versions and denies direct table access", {skip: !rawUrl}, async () => {
  const url = new URL(rawUrl!);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  assert.equal(url.pathname, "/leadflow_rag_test");
  assert.equal(url.search, "");
  const owner = new pg.Pool({connectionString:url.href});
  const api = new pg.Pool({connectionString:url.href,options:"--role=ai_leadflow_api"});
  const anonymous = new pg.Pool({connectionString:url.href,options:"--role=anon"});
  const vector = JSON.stringify([1,...Array(767).fill(0)]);
  const document = (i:number) => `a2000000-0000-4000-8000-${String(i).padStart(12,"0")}`;
  const chunk = (i:number) => `a3000000-0000-4000-8000-${String(i).padStart(12,"0")}`;
  const job = "a4000000-0000-4000-8000-000000000001";
  const frozen = "a1000000-0000-4000-8000-000000000001";
  try {
    await owner.query(await readFile(new URL("../tests/fixtures/rag-retrieval-base.sql",import.meta.url),"utf8"));
    await owner.query(await readFile(new URL("../docs/rag/playground-search.sql",import.meta.url),"utf8"));
    const approved = {admin_managed:true,index_approval:{synthetic_only:true,version:2,job_id:job}};
    for (const [id,i,status,version,metadata] of [
      [frozen,1,"ready",1,{}],
      [document(2),2,"ready",2,approved],
      [document(3),3,"ready",1,{}],
      [document(4),4,"archived",2,approved],
      [document(5),5,"ready",3,approved],
      [document(6),6,"ready",2,approved],
    ] as const) {
      await owner.query("INSERT INTO leadflow_knowledge.documents(id,title,category,status,version,metadata) VALUES($1,'Синтетический документ','test',$2,$3,$4)",[id,status,version,JSON.stringify(metadata)]);
      await owner.query("INSERT INTO leadflow_knowledge.document_chunks VALUES($1,$2,0,'Консультация стоит 3000 рублей',$3::extensions.vector,'gemini-embedding-001')",[chunk(i),id,vector]);
    }
    await owner.query("INSERT INTO leadflow_knowledge.ingestion_jobs VALUES($1,$2,2,'completed')",[job,document(2)]);
    const result = await api.query(PLAYGROUND_SQL,["консультация",vector,0.6]);
    assert.deepEqual(result.rows.map(r=>r.document_id).sort(),[frozen,document(2)].sort());
    assert.ok(result.rows.every(r=>r.semantic_match && r.lexical_match));
    await assert.rejects(api.query("SELECT * FROM leadflow_knowledge.documents"),{code:"42501"});
    await assert.rejects(anonymous.query(PLAYGROUND_SQL,["консультация",vector,0.6]),{code:"42501"});
    await assert.rejects(api.query(PLAYGROUND_SQL,["консультация","[1,2]",0.6]));
  } finally { await Promise.all([owner.end(),api.end(),anonymous.end()]); }
});
