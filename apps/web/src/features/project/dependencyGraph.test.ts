import { expect, it } from 'vitest';
import { dependencyLayout, dependencyTargets } from './dependencyGraph.js';

it('allows joining distant components and rejects self, duplicate, transitive cycle and full targets', () => {
  const tasks = [{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['b'] }, { id: 'd', dependsOn: [] }, { id: 'full', dependsOn: Array.from({ length: 20 }, (_, i) => `hidden-${i}`) }];
  expect(dependencyTargets(tasks, 'a').get('b')).toBe('duplicate');
  expect(dependencyTargets(tasks, 'c').get('a')).toBe('cycle');
  expect(dependencyTargets(tasks, 'c').get('c')).toBe('self');
  expect(dependencyTargets(tasks, 'a').get('full')).toBe('limit');
  expect(dependencyTargets(tasks, 'c').get('d')).toBeNull();
  tasks[3]!.dependsOn = ['c'];
  const layout = dependencyLayout(tasks);
  expect(layout.nodes.find(node => node.id === 'd')?.column).toBe(3);
  expect(layout.edges).toContainEqual({ from: 'c', to: 'd' });
  const reordered = dependencyLayout([{ id: 'later', dependsOn: ['first'] }, { id: 'first', dependsOn: [] }]);
  expect(reordered.sequence).toEqual(['first', 'later']);
});

it('ordnet Verzweigungen und mehrere Voraussetzungen nach dem längsten Pfad; Komponenten überlappen nicht', () => {
  const graph = dependencyLayout([{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }, { id: 'c', dependsOn: ['a', 'b'] }, { id: 'd', dependsOn: [] }, { id: 'e', dependsOn: ['d'] }]);
  expect(graph.nodes).toEqual([{ id: 'a', column: 0, row: 0 }, { id: 'b', column: 1, row: 0 }, { id: 'c', column: 2, row: 0 }, { id: 'd', column: 0, row: 1 }, { id: 'e', column: 1, row: 1 }]);
  expect(new Set(graph.nodes.map(n => `${n.column}:${n.row}`)).size).toBe(5);
});

it('erfindet keine fehlenden Ziele; Kreis-Overlays und viele unverbundene Aufgaben bleiben endlich', () => {
  const graph = dependencyLayout([{ id: 'a', dependsOn: ['hidden', 'b'] }, { id: 'b', dependsOn: ['a'] }]);
  expect(graph.nodes).toHaveLength(2);
  expect(graph.edges.some(e => e.from === 'hidden')).toBe(false);
  expect(dependencyLayout(Array.from({ length: 10_000 }, (_, i) => ({ id: String(i), dependsOn: [] }))).rows).toBe(3334);
});
