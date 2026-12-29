import { headersOf, requestPath, type NodeRequest } from 'node-http-refusal';
import { answerRequest, headersOfEveryAnswer, json, neverThrowing, type Answer } from './answers.ts';
import { pageFileCounter, type PageFileCounter } from './page-file-limit.ts';
import { pageFileProblems, servedFiles, type ServedFile } from './page-files.ts';
import { ADMIN_UI_PATHS, isPageAddress } from './paths.ts';
import { AdminUiSetupError } from './setup-error.ts';
import { signInDetails, signInProblems } from './sign-in.ts';
import type { AdminUiPage, AdminUiPageOptions } from './types.ts';

/** The host gave the page a request that it doesn't answer. */
class NotForThePage extends Error {}

/**
 * Sets up what the admin UI gives to anyone: the page's files and how
 * to sign in. It is given nothing of the service but its audience and
 * its scopes' names, so there is nothing else it could give out or
 * run. It opens nothing, fetches nothing, and takes its own copy of
 * `files`, so changing them later changes nothing.
 *
 * The host makes one for each copy of a service, and none while the
 * admin UI is off.
 *
 * @throws {AdminUiSetupError} The options have a problem that
 *   `AdminUiCheck` lists, other than `arguments_not_describable`. In
 *   production that includes having no sign-in app.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * Handing over the page's files, and switching the page off, are the
 * host's.
 * @spec(partly: "framework-runtime:requirements.admin.sign-in-not-borrowed")
 */
export function createAdminUiPage(options: AdminUiPageOptions): AdminUiPage {
  const problems = [...signInProblems(options), ...pageFileProblems(options.files)];
  if (problems.length > 0) throw new AdminUiSetupError(problems);

  const logger = neverThrowing(options.logger);
  const always = headersOfEveryAnswer(options.signInApp ? new URL(options.signInApp.issuer).origin : undefined);
  const signIn = json(200, signInDetails(options));
  const { byPath, page } = servedFiles(options.files, always['content-security-policy']!);
  const counter = pageFileCounter(() => logger.warn("the admin UI's page files have reached their limit, and only the page itself is sent until the window ends", { code: 'page_file_limit' }));

  function answerTo(req: NodeRequest): Answer {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new NotForThePage();
    const path = requestPath(req.url);
    if (path === ADMIN_UI_PATHS.signIn) return signIn;
    const file = path === null ? undefined : (byPath.get(path) ?? (isPageAddress(path) ? page : undefined));
    if (!file) throw new NotForThePage();
    return fileAnswer(req, file, file === page, counter);
  }

  return {
    handle: (req, res) => answerRequest(req, res, { always, logger, failed: 'the admin UI page failed' }, () => answerTo(req)),
  };
}

/** One file as this request gets it: whole, unchanged, or not for now. */
function fileAnswer(req: NodeRequest, file: ServedFile, isPage: boolean, counter: PageFileCounter): Answer {
  if (file.etag !== null && matches(headersOf(req).get('if-none-match'), file.etag)) return { status: 304, headers: file.headers };
  const size = file.body.byteLength;
  // A HEAD sends no file, so it is only told what a GET would get.
  const counted = req.method === 'GET' ? counter.take(size) : counter.fits(size);
  if (counted || isPage) return { status: 200, headers: file.headers, body: file.body };
  const seconds = counter.secondsLeft();
  return { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': String(seconds) }, body: `Too much has been sent for now. Try again in ${seconds} seconds.\n` };
}

/** Whether an `If-None-Match` names this `ETag`, by HTTP's weak comparison (RFC 9110 section 13.1.2). */
function matches(ifNoneMatch: string | null, etag: string): boolean {
  if (ifNoneMatch === null) return false;
  return ifNoneMatch.trim() === '*' || (ifNoneMatch.match(/"[^"]*"/g)?.includes(etag) ?? false);
}
