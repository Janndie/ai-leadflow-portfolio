// A conservative preflight screen, not DLP or proof that content is synthetic.
// Keep human approval, isolated synthetic data and least-privilege roles mandatory.
export function containsObviousSensitiveData(text: string): boolean {
  const value = text.normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/gu, "");
  return /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(value) ||
    /\b(?:AIza[\w-]{25,}|sk-[\w-]{20,}|sb_secret_[\w-]+|gh[pousr]_[\w]{20,}|github_pat_[\w_]{20,}|re_[\w-]{20,})\b/.test(value) ||
    /\b\d{7,15}:[A-Za-z0-9_-]{30,}\b/.test(value) ||
    /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/.test(value) ||
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/.test(value) ||
    /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/@:]+:[^\s/@]+@/i.test(value) ||
    /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret|secret[_ -]?key)\s*[:=]\s*["']?[^\s"']{6,}/i.test(value) ||
    /(?:\+\d[\s()-]*)?(?:\d[\s()-]*){10,15}(?!\d)/.test(value);
}
