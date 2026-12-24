import { createAuthClient } from 'better-auth/react';

/**
 * Anmelden mit Passkey (Audit F13): Das Passkey-Modul (WebAuthn) wird erst beim Klick geladen – es gehört nicht ins
 * Startpaket aller Seiten.
 */
export async function signInWithPasskey() {
  return (await passkeyClient()).signIn.passkey();
}
export async function passkeyClient() {
  const { passkeyClient: plugin } = await import('@better-auth/passkey/client');
  return createAuthClient({ basePath: '/api/auth', plugins: [plugin()] });
}
