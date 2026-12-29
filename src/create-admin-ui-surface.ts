import { requestPath, type NodeRequest } from 'node-http-refusal';
import { answerForRefusal, hostDecision } from './answer-admin-refusal.ts';
import { answerRequest, headersOfEveryAnswer, json, neverThrowing, type Answer } from './answers.ts';
import { describer } from './describe-for-caller.ts';
import { prepareOperations } from './operations.ts';
import { ADMIN_UI_PATHS } from './paths.ts';
import { referencesOf } from './references.ts';
import { AdminUiSetupError } from './setup-error.ts';
import type { AdminUiSurface, AdminUiSurfaceOptions, HostDecision } from './types.ts';

/** The host gave a request without what its token check found. */
class NoHostDecision extends Error {}

/**
 * Sets up the part of one service's admin UI that needs a token: the
 * service's description. It opens nothing and fetches nothing. The
 * host doesn't call it for a service whose admin UI is off.
 *
 * @throws {AdminUiSetupError} An operation can't be described: every
 *   `arguments_not_describable` problem, and no other.
 *
 * `AdminUiSurface` says what is served.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * Switching the page off is the host's.
 */
export function createAdminUiSurface(options: AdminUiSurfaceOptions): AdminUiSurface {
  const { service } = options;
  const references = referencesOf(service);
  const { operations, problems } = prepareOperations(service, references);
  if (problems.length > 0) throw new AdminUiSetupError(problems);

  const logger = neverThrowing(options.logger);
  const always = headersOfEveryAnswer();
  const describe = describer(service, operations, references);

  async function answerTo(req: NodeRequest, given: HostDecision): Promise<Answer> {
    const decision = await hostDecision(given);
    if (!decision) throw new NoHostDecision();
    const reads = req.method === 'GET' || req.method === 'HEAD';
    const wantsDescription = reads && requestPath(req.url) === ADMIN_UI_PATHS.description;
    if (decision.ok) {
      if (!reads) return { status: 405, headers: { allow: 'GET, HEAD' } };
      return wantsDescription ? json(200, describe(decision)) : { status: 404 };
    }
    // Only a person choosing a tenant for the description is told of their tenants.
    if (decision.outcome !== 'tenantNotNamed' || !wantsDescription) return answerForRefusal(decision);
    const { tenants, tenantNames } = decision;
    return answerForRefusal(decision, { tenants, ...(tenantNames === undefined ? {} : { tenantNames }) });
  }

  return {
    handle: (req, res, decision) => answerRequest(req, res, { always, logger, failed: 'the admin UI surface failed' }, () => answerTo(req, decision)),
  };
}
