import { callerOrRefusal, type AuthenticateResult, type CheckFailed, type Refused, type TenantNotNamed } from 'jwt-tenant-auth';
import type { NodeRequest, NodeResponse } from 'node-http-refusal';
import { answerRequest, headersOfEveryAnswer, neverThrowing, refusal as refusalAnswer, unexpected, type Answer } from './answers.ts';
import type { AdminRefusal, HostDecision } from './types.ts';

/** The most bytes the body of a 401 may have. */
const MAX_UNAUTHENTICATED_BODY = 1024;

const silent = { error: () => {}, warn: () => {} };

/** `given` when it is one of the token check's results, whole. Otherwise undefined. */
export async function hostDecision(given: unknown): Promise<HostDecision | undefined> {
  try {
    const { ok, outcome, then } = (given ?? {}) as Partial<CheckFailed> & { readonly then?: unknown };
    // A check nobody waited for. It would be waited for below, perhaps for ever.
    if (typeof then === 'function') return undefined;
    if (ok === false && outcome === 'internal') return { ok, outcome };
    // It gives back only a whole result, and `internal` for anything else.
    const result = await callerOrRefusal(async () => given as AuthenticateResult, silent);
    return result.ok || result.outcome !== 'internal' ? result : undefined;
  } catch {
    return undefined;
  }
}

/** The answer for a request without a caller. `choices` are the tenants to choose from, where they may be given. */
export function answerForRefusal(refused: Refused | TenantNotNamed | CheckFailed, choices: Omit<AdminRefusal, 'message'> = {}): Answer {
  switch (refused.outcome) {
    case 'unauthenticated':
      return unauthenticated(refused.message);
    case 'notAllowed':
      return refusalAnswer(403, { message: refused.message });
    case 'badInput':
      return refusalAnswer(400, { message: refused.message });
    case 'tenantNotNamed':
      return refusalAnswer(400, { message: refused.message, ...choices });
    case 'internal':
      return unexpected();
  }
}

function unauthenticated(message: string): Answer {
  const headers = { 'www-authenticate': 'Bearer' };
  const answer = refusalAnswer(401, { message }, headers);
  return Buffer.byteLength(answer.body!) <= MAX_UNAUTHENTICATED_BODY ? answer : refusalAnswer(401, { message: 'A valid bearer token is required.' }, headers);
}

const always = headersOfEveryAnswer();

/**
 * Answers a request that the host's token check gave no caller for,
 * in the admin UI's form. It needs nothing set up, so the host uses
 * it at the admin UI's paths while the admin UI is off too, and
 * nobody can tell from a refusal whether it is on:
 *
 * | Refusal | Answer |
 * | --- | --- |
 * | `unauthenticated` | 401, with `WWW-Authenticate: Bearer` |
 * | `notAllowed` | 403 |
 * | `badInput` | 400 |
 * | `tenantNotNamed` | 400 |
 * | `internal` | 500 |
 *
 * Each has an `AdminRefusal` as its JSON body, with the refusal's
 * message and nothing else, or `Unexpected error.` for the 500. It
 * never gives `tenants` or `tenantNames`, whatever the refusal holds:
 * only `AdminUiSurface` adds them. The 401's body is at most 1 KiB: a
 * message that would make it longer is replaced by `A valid bearer
 * token is required.` After the 500, the page tries again and doesn't
 * sign in again.
 *
 * The answer depends on the refusal and on nothing of the request but
 * whether it is a HEAD, which gets no body. Its headers, and how the
 * request's own body and connection end, are as `AdminUiSurface`
 * says. It is safe to call concurrently, and resolves once the
 * request is dealt with.
 *
 * @throws {TypeError} (by rejecting, with nothing answered) `refusal`
 *   is none of the five.
 *
 * @spec(partly: "framework-runtime:requirements.auth.valid-token")
 * Checking the token, and using this wherever the host's rules say
 * the admin UI's form applies, are the host's.
 */
export async function answerAdminRefusal(req: NodeRequest, res: NodeResponse, refusal: Refused | TenantNotNamed | CheckFailed): Promise<void> {
  const decision = await hostDecision(refusal);
  if (!decision || decision.ok) throw new TypeError("refusal isn't one of the token check's refusals.");
  await answerRequest(req, res, { always, logger: neverThrowing(), failed: 'answering an admin UI refusal failed' }, () => answerForRefusal(decision));
}
