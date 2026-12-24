import { config } from 'zod/v4/core';

/**
 * Zod without `new Function` (Test Level F14): The app's CSP bans eval; otherwise, Zod checks if it is allowed
 * to generate code at startup, and Firefox reports each attempt as a CSP error.
 */
config({ jitless: true });
