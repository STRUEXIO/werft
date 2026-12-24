import { createAuthClient } from 'better-auth/react';

/**
 * Signing in with Passkey (Audit F13): The Passkey module (WebAuthn) is loaded only at the click – it does not
 * belong in the starting package of all pages.
 */
export async function signInWithPasskey() {
  return (await passkeyClient()).signIn.passkey();
}
export async function passkeyClient() {
  const { passkeyClient: plugin } = await import('@better-auth/passkey/client');
  return createAuthClient({ basePath: '/api/auth', plugins: [plugin()] });
}
