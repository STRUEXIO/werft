import { describe, expect, it } from 'vitest';
import { isChatModel, modelInfo, sortModels } from '@werft/contracts';

describe('ADR 0331: Model catalogue', () => {
  it('knows the common models with class and price', () => {
    expect(modelInfo('gpt-6.1-terra')).toMatchObject({ tier: 'medium', known: true, price: { input: 1, output: 5 } });
    expect(modelInfo('gpt-6-luna')).toMatchObject({ tier: 'small', price: { input: 0.1, output: 0.5 } });
    expect(modelInfo('gpt-6.1-sol').uses).toContain('planning');
    expect(modelInfo('claude-haiku-5-5')).toMatchObject({ tier: 'small', known: true });
  });
  it('Values unknown only by name', () => {
    expect(modelInfo('llama3.3:70b')).toMatchObject({ tier: 'strong', known: false, price: null });
    expect(modelInfo('qwen3:8b')).toMatchObject({ tier: 'small', known: false });
    expect(modelInfo('mein-modell')).toMatchObject({ tier: null, uses: [] });
  });
  it('filters non-text models and sorts known ones first', () => {
    expect(['text-embedding-4', 'whisper-2', 'gpt-6-luna'].filter(isChatModel)).toEqual(['gpt-6-luna']);
    expect(sortModels(['zeta', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-terra'])).toEqual(['gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'zeta']);
  });
});
