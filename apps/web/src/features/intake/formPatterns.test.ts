import { describe, expect, it } from 'vitest';
import { createFormInput } from '@werft/contracts';
import { FORM_PATTERNS } from './formPatterns.js';

describe('Form templates (ADR 0099)', () => {
  it('all samples are valid forms; confirmation only with mandatory field "Email"', () => {
    expect(FORM_PATTERNS.map((p) => p.key)).toEqual(['workshop', 'helfer', 'briefing', 'service']);
    for (const p of FORM_PATTERNS) {
      const r = createFormInput.safeParse({ opId: 'a'.repeat(26), id: '00000000-0000-4000-8000-000000000000', title: p.title, intro: p.intro, confirm: p.confirm, fields: p.fields, verifyEmail: p.verifyEmail });
      expect(r.success, `${p.key}: ${r.error?.message}`).toBe(true);
      if (p.verifyEmail) expect(p.fields.some((f) => f.role === 'email' && f.kind === 'email' && f.required && !f.showIf)).toBe(true);
      expect(p.fields.length).toBeLessThanOrEqual(8);
    }
  });
});
