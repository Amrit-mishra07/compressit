import { describe, expect, it } from 'vitest';
import { comparePageText, hasDevanagari, normalizePdfText } from '../textDiff';

describe('textDiff', () => {
  it('normalizes with NFC only, expands Latin ligatures, strips soft hyphens, preserves ZWJ/ZWNJ', () => {
    // \u0958 (precomposed QA) canonically normalizes under NFC to \u0915\u093C.
    expect(normalizePdfText('\u0958')).toBe('\u0915\u093C');
    // NFC must NOT fold compatibility superscripts like \u00B2 into "2" (unlike NFKC/NFKD).
    expect(normalizePdfText('m\u00B2')).toBe('m\u00B2');
    // Soft hyphen removed, Latin ligatures expanded, whitespace collapsed.
    expect(normalizePdfText('o\uFB03ce\u00AD   \uFB01le\u00A0\n\t\uFB02ow\uFB00\uFB04\uFB05\uFB06')).toBe(
      'office file flowfffflstst',
    );
    // ZWNJ / ZWJ preserved for Indic shaping.
    expect(normalizePdfText('क\u200Dष क\u200Cष')).toBe('क\u200Dष क\u200Cष');
  });

  it('detects Devanagari script accurately', () => {
    expect(hasDevanagari('भारत सरकार')).toBe(true);
    expect(hasDevanagari('Government of India')).toBe(false);
  });

  it('accepts equivalent Devanagari text with precomposed vs decomposed nukta and ligature variance', () => {
    const orig = 'आवेदन\u00AD पत्र \u0958\u093E\u0928\u0942\u0928 \uFB01le   2026';
    const cand = 'आवेदन पत्र \u0915\u093C\u093E\u0928\u0942\u0928 file 2026';
    const res = comparePageText(orig, cand);
    expect(res.passed).toBe(true);
    expect(res.similarity).toBe(1);
    expect(res.devanagariRecall).toBe(1);
    expect(res.rejectionCodes).toEqual([]);
  });

  it('hard-rejects newly introduced replacement char U+FFFD and PUA characters', () => {
    const r1 = comparePageText('Hello world 12345', 'Hello world 12345\uFFFD');
    expect(r1.passed).toBe(false);
    expect(r1.newReplacementChars).toBe(1);
    expect(r1.rejectionCodes).toContain('pdf-verify-text-broken');

    const r2 = comparePageText('आवेदन पत्र', 'आवेदन पत्र\uE001');
    expect(r2.passed).toBe(false);
    expect(r2.newPuaChars).toBe(1);
    expect(r2.rejectionCodes).toContain('pdf-verify-text-broken');
    expect(r2.rejectionCodes).toContain('pdf-verify-devanagari-broken');

    // Pre-existing U+FFFD in original with same count in candidate does not add a new-char failure.
    const r3 = comparePageText('Item \uFFFD ok', 'Item \uFFFD ok');
    expect(r3.passed).toBe(true);
    expect(r3.newReplacementChars).toBe(0);
  });

  it('rejects general similarity below 0.985 via char sequence and token multiset checks', () => {
    const orig = 'The quick brown fox jumps over the lazy dog near the river bank today';
    const cand = 'The quick brown fox jumps over the lazy cat near the river bank today';
    const res = comparePageText(orig, cand);
    // 1 changed word out of 14 tokens -> token Dice = 26/28 = 0.928 < 0.985
    expect(res.passed).toBe(false);
    expect(res.tokenSimilarity).toBeLessThan(0.985);
    expect(res.rejectionCodes).toContain('pdf-verify-text-broken');
  });

  it('rejects dropped Devanagari matra or virama even when overall page similarity is high', () => {
    const base = 'प्रशासकीय कार्यप्रणाली के अंतर्गत सभी दस्तावेज समय पर प्रस्तुत करना अनिवार्य है। ';
    const orig = base.repeat(12);
    // Drop a single virama (\u094D) from the first word -> mark recall < 0.995?
    // Drop 2 matras across 12 repeats (out of ~100+ marks) so markRecall dips below 0.995.
    let dropped = orig;
    let removed = 0;
    dropped = [...dropped]
      .filter((ch) => {
        if (ch === '\u094D' && removed < 2) {
          removed++;
          return false;
        }
        return true;
      })
      .join('');
    const res = comparePageText(orig, dropped);
    expect(res.hasDevanagari).toBe(true);
    expect(res.devanagariRecall).toBeDefined();
    expect(res.devanagariRecall!).toBeLessThan(0.995);
    expect(res.passed).toBe(false);
    expect(res.rejectionCodes).toContain('pdf-verify-devanagari-broken');
  });

  it('treats two empty pages as passing with similarity 1', () => {
    const res = comparePageText('   ', '\n\t');
    expect(res.passed).toBe(true);
    expect(res.similarity).toBe(1);
  });
});
