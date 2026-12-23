import type { AdminUiProblem } from './types.ts';

/**
 * The admin UI can't be set up. The message holds every problem's
 * `message`, each on a line of its own, and is safe to log.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * @spec(partly: "framework-runtime:requirements.admin.sign-in-not-borrowed")
 * Not starting is the host's.
 */
export class AdminUiSetupError extends Error {
  override readonly name = 'AdminUiSetupError' as const;
  /** Every problem found, at least one. */
  readonly problems: readonly AdminUiProblem[];
  constructor(problems: readonly AdminUiProblem[]) {
    super(problems.map((problem) => problem.message).join('\n'));
    this.problems = Object.freeze([...problems]);
  }
}
