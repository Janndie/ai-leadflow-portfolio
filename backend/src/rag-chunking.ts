export const CHUNK_MAX_CHARS = 1200;
export const CHUNK_OVERLAP_CHARS = 160;
export const DOCUMENT_MAX_CHARS = 500_000;
export const DOCUMENT_MAX_CHUNKS = 1000;

export type KnowledgeChunk = {
  index: number;
  content: string;
  // Offsets are Unicode code points in the normalized document, end exclusive.
  start: number;
  end: number;
};

export function normalizeDocument(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

function findEnd(chars: string[], start: number, hardEnd: number): number {
  if (hardEnd === chars.length) return hardEnd;
  const minEnd = start + Math.ceil(CHUNK_MAX_CHARS * 0.65);
  const boundaries: Array<(i: number) => boolean> = [
    i => chars[i - 1] === "\n" && chars[i - 2] === "\n",
    i => /[.!?。！？…]/u.test(chars[i - 1]) && /\s/u.test(chars[i]),
    i => chars[i - 1] === "\n",
    i => /\s/u.test(chars[i - 1]),
  ];
  for (const boundary of boundaries) {
    for (let i = hardEnd; i >= minEnd; i--) {
      if (boundary(i)) return i;
    }
  }
  return hardEnd;
}

function nextStart(chars: string[], start: number, end: number): number {
  const target = Math.max(start + 1, end - CHUNK_OVERLAP_CHARS);
  // Start at a word boundary near the target if possible.
  for (let i = target; i < Math.min(end, target + 40); i++) {
    if (/\s/u.test(chars[i - 1]) && !/\s/u.test(chars[i])) return i;
  }
  return target;
}

/** Pure, deterministic chunking. No content is sent to an external provider here. */
export function chunkDocument(text: string): KnowledgeChunk[] {
  if (typeof text !== "string" || text.length > DOCUMENT_MAX_CHARS * 2) {
    throw new Error("INVALID_DOCUMENT");
  }
  const normalized = normalizeDocument(text);
  const chars = Array.from(normalized);
  if (!chars.length || chars.length > DOCUMENT_MAX_CHARS) {
    throw new Error("INVALID_DOCUMENT");
  }

  const chunks: KnowledgeChunk[] = [];
  let start = 0;
  while (start < chars.length) {
    const end = findEnd(chars, start, Math.min(start + CHUNK_MAX_CHARS, chars.length));
    const content = chars.slice(start, end).join("");
    // Whitespace-only windows carry no semantic information.
    if (content.trim()) {
      if (chunks.length >= DOCUMENT_MAX_CHUNKS) throw new Error("INVALID_DOCUMENT");
      chunks.push({ index: chunks.length, content, start, end });
    }
    if (end === chars.length) break;
    start = nextStart(chars, start, end);
  }
  if (!chunks.length) throw new Error("INVALID_DOCUMENT");
  return chunks;
}
