/**
 * ADR 0283: process lifecycle for updates without downtime. On SIGTERM the process first reports "not ready"
 * (load balancers stop sending new requests), waits `WERFT_SHUTDOWN_DRAIN_SECONDS`, then finishes running requests and
 * closes WebSockets with 1012 ("service restart") so clients reconnect to another process.
 */
let draining = false;
export const isDraining = () => draining;
export const startDraining = () => {
  draining = true;
};
export const drainSeconds = () => {
  const n = Number(process.env.WERFT_SHUTDOWN_DRAIN_SECONDS ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 120) : 0;
};
/** Für Tests */
export const resetDraining = () => {
  draining = false;
};
