import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chunkDocument, normalizeDocument, CHUNK_MAX_CHARS, CHUNK_OVERLAP_CHARS,
  DOCUMENT_MAX_CHARS, DOCUMENT_MAX_CHUNKS,
} from "./rag-chunking.js";

test("short documents retain text and normalize line endings", () => {
  const text = "  # Услуги\r\n\r\nИнтеграция CRM.  ";
  const normalized = "# Услуги\n\nИнтеграция CRM.";
  assert.deepEqual(chunkDocument(text), [
    { index: 0, content: normalized, start: 0, end: Array.from(normalized).length },
  ]);
});

test("paragraph boundaries are preferred over later word boundaries", () => {
  const text = "а".repeat(800) + "\n\n" + "Услуги CRM. ".repeat(100);
  const chunks = chunkDocument(text);
  assert.equal(chunks[0].end, 802);
  assert.ok(chunks[0].content.endsWith("\n\n"));
  assert.ok(chunks[1].start < chunks[0].end);
});

test("sentence boundaries are preferred when paragraphs are absent", () => {
  const text = "а".repeat(850) + ". " + "б".repeat(900);
  assert.equal(chunkDocument(text)[0].end, 851);
});

test("chunks are deterministic, bounded, ordered and preserve coverage", () => {
  const text = "Интеграция CRM. Автоматизация заявок. Сопровождение. ".repeat(180);
  const normalized = Array.from(normalizeDocument(text));
  const chunks = chunkDocument(text);
  assert.deepEqual(chunks, chunkDocument(text));
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks.at(-1)?.end, normalized.length);
  for (const [i, chunk] of chunks.entries()) {
    assert.equal(chunk.index, i);
    assert.ok(chunk.end - chunk.start <= CHUNK_MAX_CHARS);
    assert.equal(chunk.content, normalized.slice(chunk.start, chunk.end).join(""));
    if (i > 0) {
      const previous = chunks[i - 1];
      assert.ok(chunk.start > previous.start);
      assert.ok(chunk.end > previous.end);
      assert.ok(previous.end - chunk.start > 0);
      assert.ok(previous.end - chunk.start <= CHUNK_OVERLAP_CHARS);
    }
  }
});

test("long unbroken Unicode text splits without breaking surrogate pairs", () => {
  const text = "😀".repeat(3000);
  const chunks = chunkDocument(text);
  assert.equal(chunks[0].end, CHUNK_MAX_CHARS);
  assert.equal(chunks[1].start, CHUNK_MAX_CHARS - CHUNK_OVERLAP_CHARS);
  assert.equal(chunks.at(-1)?.end, 3000);
  for (const chunk of chunks) {
    assert.ok(Array.from(chunk.content).every(c => c === "😀"));
  }
});

test("whitespace-only windows are omitted and input limits are enforced", () => {
  const chunks = chunkDocument("Начало" + " ".repeat(4000) + "Конец");
  assert.ok(chunks.every(c => c.content.trim()));
  assert.ok(chunks[0].content.includes("Начало"));
  assert.ok(chunks.at(-1)?.content.includes("Конец"));
  assert.throws(() => chunkDocument(" \n\t "), /INVALID_DOCUMENT/);
  assert.throws(() => chunkDocument("x".repeat(DOCUMENT_MAX_CHARS + 1)), /INVALID_DOCUMENT/);
  assert.ok(chunkDocument("x".repeat(DOCUMENT_MAX_CHARS)).length <= DOCUMENT_MAX_CHUNKS);
});
