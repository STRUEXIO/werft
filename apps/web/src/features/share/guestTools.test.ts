import { describe, expect, it } from 'vitest';
import { allowsTool, memberToolChoices, toggleTool, toolChoiceOf, toolChoices, toolsPreview } from './GuestTools.js';

/** ADR 0235–0237: Werkzeugauswahl für Gäste, Projektlinks und Mitglieder */
describe('Werkzeugauswahl', () => {
  it('Gäste: null heißt alle üblichen Werkzeuge – ohne Datenwerkzeuge', () => {
    expect(allowsTool(null, 'docs')).toBe(true);
    expect(allowsTool(null, 'budget')).toBe(false);
    const without = toggleTool(null, 'files', false);
    expect(without).toEqual(['overview', 'docs', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans']);
    expect(toggleTool(without, 'files', true)).toBeNull();
    // Budget ausdrücklich dazu: Liste statt null
    expect(toggleTool(null, 'budget', true)).toEqual(['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans', 'budget']);
  });
  it('Projektlinks bieten Personen und Eingang nicht an', () => {
    expect(toolChoices(['docs', 'people', 'intake', 'budget', 'resources'], 'link')).toEqual(['docs', 'budget', 'resources']);
    expect(toolChoices(['docs', 'people', 'intake', 'budget'], 'guest')).toEqual(['docs', 'intake', 'budget', 'people']);
  });
  it('Bestand „Material aus“ = Material-Werkzeuge abgewählt', () => {
    expect(toolChoiceOf(null, false)).toEqual(['overview', 'events', 'approvals', 'polls', 'plans']);
    expect(toolChoiceOf(['docs', 'events'], false)).toEqual(['events']);
    expect(toolChoiceOf(['docs'], true)).toEqual(['docs']);
  });
  it('Vorschau-Kennung: leer = nur Aufgaben, null = alle', () => {
    expect(toolsPreview([])).toBe('');
    expect(toolsPreview(['docs', 'talk'])).toBe('docs,talk');
    expect(toolsPreview(null)).toBeNull();
  });
  it('Mitglieder: alle Werkzeuge einschließlich Ziele, Zeit und Datenwerkzeuge abwählbar', () => {
    expect(memberToolChoices(['docs', 'goals', 'time', 'intake'])).toEqual(['docs', 'goals', 'time', 'intake']);
    expect(allowsTool(null, 'budget', 'member')).toBe(true);
    expect(toggleTool(null, 'budget', false, 'member')).toEqual(['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans', 'goals', 'time', 'intake', 'people', 'resources']);
    expect(toolChoiceOf(null, false, 'member')).toEqual(['overview', 'events', 'approvals', 'polls', 'plans', 'goals', 'time', 'intake', 'budget', 'people', 'resources']);
  });
});
