import type { ServerResponse } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import type { Socket } from 'node:net';
import { callerOrRefusal, type Authenticated, type FailureLogger } from 'jwt-tenant-auth';
import { answerAndClose, hasBody, headersOf, requestPath, takeRequestInTurn, type NodeRequest, type NodeResponse } from 'node-http-refusal';
import { describer } from './describe-for-caller.ts';
import { prepareOperations } from './operations.ts';
import { pageFileProblems, servedFiles } from './page-files.ts';
import { ADMIN_UI_PATHS, FILES_PREFIX } from './paths.ts';
import { referencesOf } from './references.ts';
import { AdminUiSetupError } from './setup-error.ts';
import { signInDetails, signInProblems } from './sign-in.ts';
import type { AdminRefusal, AdminUiSurface, AdminUiSurfaceOptions, SignInApp } from './types.ts';

/** The most bytes the body of a 401 may have. */
const MAX_UNAUTHENTICATED_BODY = 1024;
/** Sent with a file that browsers may keep, in place of `no-store`. */
const KEEP = { 'cache-control': 'max-age=31536000, immutable' };

/** One answer, apart from the headers every answer has. */
interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  /** Whether the token check refused the request, or something failed: the connection or stream then ends with the answer. */
  readonly ends?: boolean;
}

const json = (status: number, value: unknown, headers: Readonly<Record<string, string>> = {}): Answer => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
const refusal = (status: number, body: AdminRefusal, headers?: Readonly<Record<string, string>>): Answer => ({ ...json(status, body, headers), ends: true });
const unexpected = (): Answer => refusal(500, { message: 'Unexpected error.' });

function unauthenticated(message: string): Answer {
  const headers = { 'www-authenticate': 'Bearer' };
  const answer = refusal(401, { message }, headers);
  return Buffer.byteLength(answer.body!) <= MAX_UNAUTHENTICATED_BODY ? answer : refusal(401, { message: 'A valid bearer token is required.' }, headers);
}

/** What keeps other sites and foreign scripts out of the page. */
function headersOfEveryAnswer(app: SignInApp | undefined): Readonly<Record<string, string>> {
  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${app ? ` ${new URL(app.issuer).origin}` : ''}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
  return {
    'content-security-policy': policy.join('; '),
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'no-store',
  };
}

const consoleLogger: FailureLogger = {
  error: (message, details) => console.error(message, details ?? {}),
  warn: (message, details) => console.warn(message, details ?? {}),
};

/** The logger, with whatever it throws ignored. */
function neverThrowing(logger: FailureLogger): FailureLogger {
  const quietly = (level: 'error' | 'warn') => (message: string, details?: Record<string, unknown>) => {
    try {
      logger[level](message, details);
    } catch {}
  };
  return { error: quietly('error'), warn: quietly('warn') };
}

/** The name of an error's class. Not its `name`, which can be set to anything. */
function classOf(error: unknown): string {
  try {
    if (error instanceof Error && typeof error.constructor.name === 'string') return error.constructor.name;
  } catch {}
  return typeof error;
}

/** Whether a request has a body, from its headers alone. Over HTTP/2 a body needs no header that says so. */
function comesWithBody(req: NodeRequest): boolean {
  return req.httpVersionMajor === 2 ? !(req as Http2ServerRequest).stream.endAfterHeaders : hasBody(req);
}

/** What to call when each connection closes, so that however many requests wait on one, it has one listener. */
const onClose = new WeakMap<Socket, Set<() => void>>();

function callsOnClose(socket: Socket): Set<() => void> {
  let calls = onClose.get(socket);
  if (!calls) {
    const added = new Set<() => void>();
    onClose.set(socket, added);
    socket.once('close', () => added.forEach((call) => call()));
    calls = added;
  }
  return calls;
}

/** Runs `answer` when it is the request's turn on its connection. Resolves too when the connection closes first. */
async function inTurn(req: NodeRequest, res: NodeResponse, answer: () => Promise<void>): Promise<void> {
  if (req.httpVersionMajor === 2) return answer();
  const calls = callsOnClose(req.socket);
  let gone!: () => void;
  const closed = new Promise<void>((resolve) => (gone = resolve));
  calls.add(gone);
  try {
    await Promise.race([takeRequestInTurn(req, res, answer), closed]);
  } finally {
    calls.delete(gone);
  }
}

/** An address inside the page: `/admin`, or one below it whose last part has no `.`, so it is no file's. */
const isPageAddress = (path: string): boolean => path === ADMIN_UI_PATHS.page || (path.startsWith(FILES_PREFIX) && !path.slice(path.lastIndexOf('/')).includes('.'));

/**
 * Sets up the admin UI for one service. It opens nothing, fetches
 * nothing, and takes its own copy of `files`, so changing them later
 * changes nothing. The host doesn't call it for a service whose
 * admin UI is off.
 *
 * @throws {AdminUiSetupError} The options have a problem that
 *   `AdminUiCheck` lists, other than `document_id_reserved`. In
 *   production that includes having no sign-in app.
 *
 * `AdminUiSurface` says what is served.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * Handing over the page's files, and switching the page off, are the
 * host's.
 * @spec(partly: "framework-runtime:requirements.admin.sign-in-not-borrowed")
 */
export function createAdminUiSurface(options: AdminUiSurfaceOptions): AdminUiSurface {
  const { service, tokenCheck, audience, files, mode } = options;
  const signInApp = options.signInApp ?? undefined;
  const references = referencesOf(service);
  const { operations, problems } = prepareOperations(service, references);
  const all = [...signInProblems({ mode, signInApp, trustedIssuers: tokenCheck.trustedIssuers }), ...pageFileProblems(files), ...problems];
  if (all.length > 0) throw new AdminUiSetupError(all);

  const logger = neverThrowing(options.logger ?? consoleLogger);
  const always = headersOfEveryAnswer(signInApp);
  const signIn = json(200, signInDetails({ mode, signInApp }, audience, service.scopes));
  const { byPath, page } = servedFiles(files);
  const describe = describer(service, operations, references);

  /** The answer for a request that needs a token: `answer`'s for a caller, or else the refusal. */
  async function withCaller(req: NodeRequest, path: string | null, answer: (authenticated: Authenticated) => Answer): Promise<Answer> {
    const checked = await callerOrRefusal(() => tokenCheck.authenticate(headersOf(req)), logger, { method: req.method, path });
    if (checked.ok) return answer(checked);
    switch (checked.outcome) {
      case 'unauthenticated':
        return unauthenticated(checked.message);
      case 'notAllowed':
        return refusal(403, { message: checked.message });
      case 'badInput':
        return refusal(400, { message: checked.message });
      case 'tenantNotNamed':
        return refusal(400, { message: checked.message, tenants: checked.tenants });
      case 'internal':
        return unexpected();
    }
  }

  async function answerTo(req: NodeRequest): Promise<Answer> {
    const path = requestPath(req.url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return withCaller(req, path, () => ({ status: 405, headers: { allow: 'GET, HEAD' } }));
    if (path === ADMIN_UI_PATHS.signIn) return signIn;
    if (path === ADMIN_UI_PATHS.description) return withCaller(req, path, (authenticated) => json(200, describe(authenticated)));
    const file = path === null ? undefined : (byPath.get(path) ?? (isPageAddress(path) ? page : undefined));
    if (file) return { status: 200, headers: { 'content-type': file.contentType, ...(file.kept ? KEEP : {}) }, body: file.body };
    return withCaller(req, path, () => ({ status: 404 }));
  }

  function send(req: NodeRequest, given: NodeResponse, { status, headers, body = '', ends = false }: Answer): void {
    const all = { ...always, ...headers };
    if (ends || comesWithBody(req)) return answerAndClose(req, given, status, all, body);
    const res = given as ServerResponse;
    if (res.destroyed) return;
    res.writeHead(status, { ...all, 'content-length': String(Buffer.byteLength(body)) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function answer(req: NodeRequest, res: NodeResponse): Promise<void> {
    try {
      send(req, res, await answerTo(req));
    } catch (error) {
      logger.error('the admin UI surface failed', { error: classOf(error) });
      // Cuts off an answer that had begun.
      send(req, res, unexpected());
    }
  }

  return {
    async handle(req, res) {
      try {
        await inTurn(req, res, () => answer(req, res));
      } catch {
        // Even the 500 couldn't be sent, and the failure before it is logged.
        (res as ServerResponse).destroy();
      }
    },
  };
}
