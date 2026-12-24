import { createAuthClient } from 'better-auth/react';
import { magicLinkClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  basePath: '/api/auth',
  // Passkeys: platform/passkey.ts (loaded only when required)
  plugins: [magicLinkClient()],
});
