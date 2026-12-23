import type { ServiceDescription } from 'graphql-command-runner';
import { AdminUiSetupError } from './setup-error.ts';
import type { AdminUiProblem } from './types.ts';

/** What the ID of every generated document starts with, and no other document's may. */
const RESERVED = 'admin-ui:';

/** The ID an operation's generated document is registered under. */
export const documentId = (operation: string): string => RESERVED + operation;

/**
 * The documents to register with GraphQL while the admin UI is on,
 * by ID: the runner's `responseDocument` of every operation of the
 * service, unchanged, and nothing else. It is a new, frozen object
 * of the form graphql-surface takes as `registeredDocuments`. So the
 * host registers
 * `{ ...own, ...adminDocuments(service, own) }`. Each holds one
 * operation and no introspection.
 *
 * An operation's ID is `admin-ui:` and its name, such as
 * `admin-ui:addItem`. Every ID that starts with `admin-ui:`, in that
 * case, is kept for these. `ownDocuments` are the service's own, by
 * ID, and one with such an ID is refused, so none can take another's
 * place. With the admin UI off this isn't called, and no ID is kept.
 *
 * Being registered lets nobody run a document they couldn't
 * otherwise: the runner checks scope and role on every call.
 *
 * @throws {AdminUiSetupError} An ID in `ownDocuments` starts with
 *   `admin-ui:`. Every such ID is a `document_id_reserved` problem.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * Registering them, only while the page is on, is the host's.
 */
export function adminDocuments(service: ServiceDescription, ownDocuments: { readonly [id: string]: string }): Readonly<Record<string, string>> {
  const problems = Object.keys(ownDocuments)
    .filter((id) => id.startsWith(RESERVED))
    .map((id): AdminUiProblem => ({ check: 'document_id_reserved', object: id, message: `The document ${JSON.stringify(id)} has an ID that starts with ${RESERVED}, which is kept for the admin UI's own.` }));
  if (problems.length > 0) throw new AdminUiSetupError(problems);
  return Object.freeze(Object.fromEntries(service.operations.map((operation) => [documentId(operation.name), operation.responseDocument])));
}
