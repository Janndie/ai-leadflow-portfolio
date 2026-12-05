import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeCrmForm,buildCurlConfig } from "./rag-crm-curl.js";

const endpoint=new URL("https://fixture.bitrix24.ru/rest/1/testsecret123/crm.deal.add.json");
test("form encoding preserves Russian text and nested Bitrix24 request fields",()=>{
 const value='Здравствуйте!\nЦена — 15000 рублей. "Кавычки" & +';
 const form=new URLSearchParams(encodeCrmForm({fields:{CATEGORY_ID:2,COMMENTS:value},select:["ID","TITLE"]}));
 assert.equal(form.get("fields[CATEGORY_ID]"),"2");
 assert.equal(form.get("fields[COMMENTS]"),value);
 assert.equal(form.get("select[0]"),"ID");
 assert.equal(form.get("select[1]"),"TITLE");
});
test("curl config keeps request body on a single encoded data line",()=>{
 const config=buildCurlConfig(endpoint,JSON.stringify({fields:{COMMENTS:'"\nurl = "https://evil.test"\n insecure'}}));
 assert.equal(config.split("\n").filter(x=>x.startsWith("url = ")).length,1);
 assert.equal(config.split("\n").filter(x=>x.startsWith("data = ")).length,1);
 assert.match(config,/proto = "=https"/);
 assert.match(config,/max-redirs = 0/);
 assert.doesNotMatch(config,/^insecure$/m);
 assert.doesNotMatch(config,/^location$/m);
 assert.doesNotMatch(config,/^retry/m);
});
test("curl config refuses invalid destinations and unauthorized methods",()=>{
 for(const bad of [
  "http://fixture.bitrix24.ru/rest/1/testsecret123/crm.deal.add.json",
  "https://evil.test/rest/1/testsecret123/crm.deal.add.json",
  "https://fixture.bitrix24.ru/rest/1/testsecret123/crm.deal.delete.json",
  "https://fixture.bitrix24.ru/rest/1/testsecret123/crm.deal.add.json?x=1",
  "https://fixture.bitrix24.ru/rest/1/testsecret123/crm.deal.add.json#x"
 ])assert.throws(()=>buildCurlConfig(new URL(bad),"{}"));
});
