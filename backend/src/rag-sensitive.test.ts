import assert from "node:assert/strict";
import {test} from "node:test";
import {containsObviousSensitiveData} from "./rag-sensitive.js";

test("obvious secrets and personal contacts are blocked, ordinary synthetic prices are accepted",()=>{
  for(const value of ["demo@example.test","+7 (900) 000-00-00","password=not-a-real-password","postgres://test:placeholder@localhost/db","-----BEGIN " + "PRIVATE KEY-----", "demo@ex\u200bample.test"]) assert.equal(containsObviousSensitiveData(value),true);
  for(const value of ["Стоимость от 15000 рублей.","Поддержка 14 дней.","Версия 2.0"]) assert.equal(containsObviousSensitiveData(value),false);
});
