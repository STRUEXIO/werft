import { describe, expect, it } from 'vitest';
import { isChatModel, modelInfo, sortModels } from '@werft/contracts';

describe('ADR 0331: Modellkatalog', () => {
  it('kennt die gängigen Modelle mit Klasse und Preis', () => {
    expect(modelInfo('gpt-6.1-terra')).toMatchObject({ tier: 'medium', known: true, price: { input: 1, output: 5 } });
    expect(modelInfo('gpt-6-luna')).toMatchObject({ tier: 'small', price: { input: 0.1, output: 0.5 } });
    expect(modelInfo('gpt-6.1-sol').uses).toContain('planning');
    expect(modelInfo('claude-haiku-5-5')).toMatchObject({ tier: 'small', known: true });
  });
  it('schätzt Unbekanntes nur nach dem Namen', () => {
    expect(modelInfo('llama3.3:70b')).toMatchObject({ tier: 'strong', known: false, price: null });
    expect(modelInfo('qwen3:8b')).toMatchObject({ tier: 'small', known: false });
    expect(modelInfo('mein-modell')).toMatchObject({ tier: null, uses: [] });
  });
  it('filtert Nicht-Text-Modelle und sortiert bekannte zuerst', () => {
    expect(['text-embedding-4', 'whisper-2', 'gpt-6-luna'].filter(isChatModel)).toEqual(['gpt-6-luna']);
    expect(sortModels(['zeta', 'gpt-6-luna', 'gpt-6-astra', 'gpt-6.1-terra'])).toEqual(['gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'zeta']);
  });
});
