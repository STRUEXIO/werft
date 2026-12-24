import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * ADR 0283: in-process metrics for Prometheus – HTTP requests by route group (low cardinality: no ids), durations as
 * a histogram, event loop delay. Gauges from the database are added by the monitoring module when scraped.
 */
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const requests = new Map<string, number>();
const durations = new Map<string, { buckets: number[]; sum: number; count: number }>();
const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
export const startedAt = Date.now();

/** /api/projects/<uuid>/tasks → api/projects; everything outside /api by its first segment */
export function routeGroup(path: string): string {
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'api') return parts[1] && /^[a-z][a-z-]{0,30}$/.test(parts[1]) ? `api/${parts[1]}` : 'api';
  if (['scim', 'saml', 'mcp', 'metrics'].includes(parts[0] ?? '')) return parts[0]!;
  return parts[0] === 'assets' ? 'assets' : 'app';
}

export function observe(method: string, path: string, status: number, seconds: number) {
  const route = routeGroup(path);
  const m = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(method) ? method : 'OTHER';
  const key = `${m}|${route}|${Math.floor(status / 100)}xx`;
  requests.set(key, (requests.get(key) ?? 0) + 1);
  let d = durations.get(route);
  if (!d) durations.set(route, (d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 }));
  BUCKETS.forEach((b, i) => {
    if (seconds <= b) d!.buckets[i]!++;
  });
  d.sum += seconds;
  d.count++;
}

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
export type Gauge = { name: string; help: string; type?: 'gauge' | 'counter'; values: { labels?: Record<string, string>; value: number }[] };

export function render(gauges: Gauge[]): string {
  const out: string[] = [];
  const line = (name: string, labels: Record<string, string> | undefined, value: number) => {
    const l = labels && Object.keys(labels).length ? `{${Object.entries(labels).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : '';
    out.push(`${name}${l} ${Number.isFinite(value) ? value : 0}`);
  };
  out.push('# HELP werft_http_requests_total HTTP requests by method, route group and status class', '# TYPE werft_http_requests_total counter');
  for (const [k, v] of requests) {
    const [method, route, status] = k.split('|') as [string, string, string];
    line('werft_http_requests_total', { method, route, status }, v);
  }
  out.push('# HELP werft_http_request_duration_seconds HTTP request duration by route group', '# TYPE werft_http_request_duration_seconds histogram');
  for (const [route, d] of durations) {
    BUCKETS.forEach((b, i) => line('werft_http_request_duration_seconds_bucket', { route, le: String(b) }, d.buckets[i]!));
    line('werft_http_request_duration_seconds_bucket', { route, le: '+Inf' }, d.count);
    line('werft_http_request_duration_seconds_sum', { route }, Math.round(d.sum * 1000) / 1000);
    line('werft_http_request_duration_seconds_count', { route }, d.count);
  }
  const mem = process.memoryUsage();
  const builtin: Gauge[] = [
    { name: 'werft_process_start_time_seconds', help: 'Start time of this process (unix seconds)', values: [{ value: Math.floor(startedAt / 1000) }] },
    { name: 'werft_process_resident_memory_bytes', help: 'Resident memory of this process', values: [{ value: mem.rss }] },
    { name: 'werft_nodejs_heap_used_bytes', help: 'Used V8 heap', values: [{ value: mem.heapUsed }] },
    { name: 'werft_nodejs_eventloop_delay_p99_seconds', help: 'Event loop delay, 99th percentile since the last scrape', values: [{ value: loop.percentile(99) / 1e9 }] },
  ];
  loop.reset();
  for (const g of [...builtin, ...gauges]) {
    out.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} ${g.type ?? 'gauge'}`);
    for (const v of g.values) line(g.name, v.labels, v.value);
  }
  return out.join('\n') + '\n';
}
