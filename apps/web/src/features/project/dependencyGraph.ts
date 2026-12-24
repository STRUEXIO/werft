export interface GraphTask { id: string; dependsOn: string[] }
export interface GraphNode { id: string; column: number; row: number }
export type ConnectionIssue = 'self' | 'duplicate' | 'cycle' | 'limit';

/** Ancestors cannot become successors; inspect only loaded, visible tasks. The server checks the full graph. */
export function dependencyTargets(tasks: GraphTask[], sourceId: string, limit = 20): Map<string, ConnectionIssue | null> {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const ancestors = new Set<string>(), queue = [sourceId];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (ancestors.has(id)) continue;
    ancestors.add(id);
    queue.push(...(byId.get(id)?.dependsOn ?? []));
  }
  return new Map(tasks.map(task => [task.id, task.id === sourceId ? 'self' : task.dependsOn.includes(sourceId) ? 'duplicate' : ancestors.has(task.id) ? 'cycle' : task.dependsOn.length >= limit ? 'limit' : null]));
}
/** Stabile Komponenten und längster Vorgängerpfad. Fehlende/verborgene Ziele erzeugen niemals Knoten. */
export function dependencyLayout(tasks: GraphTask[]) {
  const ids = new Set(tasks.map(t => t.id));
  const order = new Map(tasks.map((t, i) => [t.id, i]));
  const parents = new Map(tasks.map(t => [t.id, t.dependsOn.filter(id => ids.has(id) && id !== t.id)]));
  const children = new Map(tasks.map(t => [t.id, [] as string[]]));
  for (const [id, prev] of parents) for (const p of prev) children.get(p)!.push(id);
  const visited = new Set<string>(), nodes: GraphNode[] = [], sequence: string[] = [];
  const loose: string[] = [];
  let startRow = 0, columns = 1;
  for (const task of tasks) {
    if (visited.has(task.id)) continue;
    if (!parents.get(task.id)!.length && !children.get(task.id)!.length) { visited.add(task.id); loose.push(task.id); continue; }
    const component: string[] = [], queue = [task.id];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i]!;
      if (visited.has(id)) continue;
      visited.add(id); component.push(id);
      queue.push(...parents.get(id)!, ...children.get(id)!);
    }
    const levels = new Map<string, number>(), indegree = new Map(component.map(id => [id, parents.get(id)!.length]));
    const ready = component.filter(id => indegree.get(id) === 0);
    for (let i = 0; i < ready.length; i++) {
      const id = ready[i]!, level = levels.get(id) ?? 0;
      levels.set(id, level);
      for (const child of children.get(id)!) {
        levels.set(child, Math.max(levels.get(child) ?? 0, level + 1));
        indegree.set(child, indegree.get(child)! - 1);
        if (indegree.get(child) === 0) ready.push(child);
      }
    }
    const used = new Map<number, number>();
    // Eingangsreihenfolge bleibt innerhalb derselben Ebene erhalten; Kreis-Overlays bekommen einen sicheren Platz.
    for (const id of component.sort((a, b) => order.get(a)! - order.get(b)!)) {
      const column = levels.get(id) ?? 0, row = used.get(column) ?? 0;
      used.set(column, row + 1); nodes.push({ id, column, row: startRow + row }); columns = Math.max(columns, column + 1);
    }
    sequence.push(...component.slice().sort((a, b) => (levels.get(a) ?? 0) - (levels.get(b) ?? 0) || order.get(a)! - order.get(b)!));
    startRow += Math.max(1, ...used.values());
  }
  const looseColumns = Math.min(3, loose.length);
  for (let i = 0; i < loose.length; i++) nodes.push({ id: loose[i]!, column: i % looseColumns, row: startRow + Math.floor(i / looseColumns) });
  if (loose.length) { columns = Math.max(columns, looseColumns); startRow += Math.ceil(loose.length / looseColumns); }
  return { nodes, sequence: [...sequence, ...loose], columns, rows: startRow, edges: tasks.flatMap(t => parents.get(t.id)!.map(from => ({ from, to: t.id }))) };
}
