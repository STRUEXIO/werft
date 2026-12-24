import { describe, expect, it } from 'vitest';
import { allowsTool, memberToolChoices, toggleTool, toolChoiceOf, toolChoices, toolsPreview } from './GuestTools.js';

/** ADR 0235–0237: Tool selection for guests, project links and members */
describe('Tool selection', () => {
  it('Guests: zero means all the usual tools – without data tools', () => {
    expect(allowsTool(null, 'docs')).toBe(true);
    expect(allowsTool(null, 'budget')).toBe(false);
    const without = toggleTool(null, 'files', false);
    expect(without).toEqual(['overview', 'docs', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans']);
    expect(toggleTool(without, 'files', true)).toBeNull();
    // Budget explicitly on this: list instead of zero
    expect(toggleTool(null, 'budget', true)).toEqual(['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans', 'budget']);
  });
  it('Project links do not offer people and entrance', () => {
    expect(toolChoices(['docs', 'people', 'intake', 'budget', 'resources'], 'link')).toEqual(['docs', 'budget', 'resources']);
    expect(toolChoices(['docs', 'people', 'intake', 'budget'], 'guest')).toEqual(['docs', 'intake', 'budget', 'people']);
  });
  it('Stock “Material from” = Material tools selected out of stock', () => {
    expect(toolChoiceOf(null, false)).toEqual(['overview', 'events', 'approvals', 'polls', 'plans']);
    expect(toolChoiceOf(['docs', 'events'], false)).toEqual(['events']);
    expect(toolChoiceOf(['docs'], true)).toEqual(['docs']);
  });
  it('Preview identifier: blank = only tasks, zero = all', () => {
    expect(toolsPreview([])).toBe('');
    expect(toolsPreview(['docs', 'talk'])).toBe('docs,talk');
    expect(toolsPreview(null)).toBeNull();
  });
  it('Members: all tools including goals, time and data tools can be re-selected', () => {
    expect(memberToolChoices(['docs', 'goals', 'time', 'intake'])).toEqual(['docs', 'goals', 'time', 'intake']);
    expect(allowsTool(null, 'budget', 'member')).toBe(true);
    expect(toggleTool(null, 'budget', false, 'member')).toEqual(['overview', 'docs', 'files', 'talk', 'journal', 'events', 'approvals', 'polls', 'plans', 'goals', 'time', 'intake', 'people', 'resources']);
    expect(toolChoiceOf(null, false, 'member')).toEqual(['overview', 'events', 'approvals', 'polls', 'plans', 'goals', 'time', 'intake', 'budget', 'people', 'resources']);
  });
});
