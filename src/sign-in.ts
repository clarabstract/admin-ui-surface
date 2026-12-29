import type { AdminUiProblem, SignInApp, SignInDetails, SignInSettings } from './types.ts';

/** The most bytes the sign-in details may have, as they are sent. */
const MAX_DETAILS_BYTES = 2048;

/** Only these exact values name a mode that isn't production, so a typo fails closed. */
const isProduction = (mode: unknown): boolean => mode !== 'development' && mode !== 'test';

/**
 * What is wrong with the sign-in settings, or an empty list. The
 * host can ask before it has a database, a runner or a token check,
 * and refuses to start when the list isn't empty.
 *
 * It finds the `sign_in_app_missing`, `sign_in_app_invalid` and
 * `sign_in_details_too_long` that `createAdminUiPage` would throw
 * for the same settings, in the same words. It never throws and
 * reads nothing else.
 *
 * @spec(partly: "framework-runtime:requirements.admin.sign-in-not-borrowed")
 * @spec(partly: "framework-runtime:requirements.auth.valid-token")
 * Not starting, and naming its own setting, are the host's.
 */
export function signInProblems(settings: SignInSettings): readonly AdminUiProblem[] {
  const given = (settings ?? {}) as SignInSettings;
  const { mode, signInApp, trustedIssuers } = given;
  // Settings may come from JSON, where nothing is written as null.
  if (signInApp === undefined || signInApp === null) {
    if (!isProduction(mode)) return [];
    return [{ check: 'sign_in_app_missing', object: 'signInApp', message: 'signInApp is missing: in production the admin UI needs an app to sign in with.' }];
  }
  const problems: AdminUiProblem[] = [];
  const { issuer, clientId } = signInApp as Partial<SignInApp>;
  if (typeof issuer !== 'string' || !Array.isArray(trustedIssuers) || !trustedIssuers.includes(issuer)) {
    problems.push({ check: 'sign_in_app_invalid', object: 'signInApp.issuer', message: "signInApp.issuer isn't one of the token check's trusted issuers, written exactly the same." });
  }
  if (typeof clientId !== 'string' || clientId === '') {
    problems.push({ check: 'sign_in_app_invalid', object: 'signInApp.clientId', message: "signInApp.clientId isn't a non-empty string." });
  }
  if (tooLong(given)) {
    problems.push({ check: 'sign_in_details_too_long', object: 'signInApp', message: `signInApp makes the sign-in details too long: with the audience and the scopes they are over ${MAX_DETAILS_BYTES} bytes.` });
  }
  return problems;
}

function tooLong(settings: SignInSettings): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(signInDetails(settings))) > MAX_DETAILS_BYTES;
  } catch {
    // Something in them is no text at all, which the types rule out.
    return false;
  }
}

/** What is given to anyone who asks how to sign in. */
export function signInDetails({ signInApp, mode, audience, scopes }: SignInSettings): SignInDetails {
  // Copied field by field, so that nothing else the setting may hold is given out.
  const app = signInApp ? { issuer: signInApp.issuer, clientId: signInApp.clientId, audience, scopes: [scopes.read, scopes.write, scopes.admin, 'offline_access'] as const } : null;
  return { app, tokenByHand: !isProduction(mode) };
}
