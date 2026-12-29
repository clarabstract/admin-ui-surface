// How every answer of the admin UI is sent: its headers, what becomes of the
// request's body and connection, and what happens when answering fails.
import type { ServerResponse } from 'node:http';
import type { Http2ServerRequest } from 'node:http2';
import type { Socket } from 'node:net';
import type { FailureLogger } from 'jwt-tenant-auth';
import { answerAndClose, hasBody, takeRequestInTurn, type NodeRequest, type NodeResponse } from 'node-http-refusal';
import type { AdminRefusal } from './types.ts';

/** One answer, apart from the headers every answer has. */
export interface Answer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  /** Whether the connection or stream ends with the answer, even when the request has no body. */
  readonly ends?: boolean;
}

export const json = (status: number, value: unknown, headers: Readonly<Record<string, string>> = {}): Answer => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) });
/** An answer to a request that came without a caller, or that failed. */
export const refusal = (status: number, body: AdminRefusal, headers?: Readonly<Record<string, string>>): Answer => ({ ...json(status, body, headers), ends: true });
export const unexpected = (): Answer => refusal(500, { message: 'Unexpected error.' });

/** What keeps other sites and foreign scripts out. `issuerOrigin` is the one other origin the page may call. */
export function headersOfEveryAnswer(issuerOrigin?: string): Readonly<Record<string, string>> {
  const policy = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${issuerOrigin === undefined ? '' : ` ${issuerOrigin}`}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];
  return Object.freeze({
    'content-security-policy': policy.join('; '),
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'no-store',
  });
}

const consoleLogger: FailureLogger = {
  error: (message, details) => console.error(message, details ?? {}),
  warn: (message, details) => console.warn(message, details ?? {}),
};

/** The logger, or the console, with whatever it throws ignored. */
export function neverThrowing(logger: FailureLogger = consoleLogger): FailureLogger {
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

function send(req: NodeRequest, given: NodeResponse, always: Readonly<Record<string, string>>, { status, headers, body = '', ends = false }: Answer): void {
  const all = { ...always, ...headers };
  if (ends || comesWithBody(req)) return answerAndClose(req, given, status, all, body);
  const res = given as ServerResponse;
  if (res.destroyed) return;
  // A 304 says nothing of a body: a length of 0 would be the file's.
  res.writeHead(status, status === 304 ? all : { ...all, 'content-length': String(Buffer.byteLength(body)) });
  res.end(status === 304 || req.method === 'HEAD' ? undefined : body);
}

/** Answers one request with what `answerTo` gives, or the 500 when that fails. Never rejects. */
export async function answerRequest(
  req: NodeRequest,
  res: NodeResponse,
  { always, logger, failed }: { readonly always: Readonly<Record<string, string>>; readonly logger: FailureLogger; readonly failed: string },
  answerTo: () => Answer | Promise<Answer>,
): Promise<void> {
  try {
    await inTurn(req, res, async () => {
      try {
        send(req, res, always, await answerTo());
      } catch (error) {
        logger.error(failed, { error: classOf(error) });
        // Cuts off an answer that had begun.
        send(req, res, always, unexpected());
      }
    });
  } catch {
    // Even the 500 couldn't be sent, and the failure before it is logged.
    (res as ServerResponse).destroy();
  }
}
