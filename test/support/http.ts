import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import net, { type AddressInfo } from 'node:net';
export function memoryLogger() {
  const entries: { level: string; message: string; details?: Record<string, unknown> | undefined }[] = [];
  const at = (level: string) => (message: string, details?: Record<string, unknown>) => void entries.push({ level, message, details });
  return { entries, error: at('error'), warn: at('warn') };
}

export interface Listening {
  readonly port: number;
  /** The calls of `handle` that have not resolved, and what any rejected with. */
  readonly open: Set<Promise<void>>;
  readonly rejected: unknown[];
  [Symbol.asyncDispose](): Promise<void>;
}

export type Handler = (req: any, res: any) => Promise<void>;

/** A handler behind Node's server, given `request` and `checkContinue` events as the host gives them. */
export async function serve(handler: Handler, version: 1 | 2 = 1): Promise<Listening> {
  const open = new Set<Promise<void>>();
  const rejected: unknown[] = [];
  const listener = (req: any, res: any) => {
    const done = handler(req, res).catch((error) => void rejected.push(error)).finally(() => open.delete(done));
    open.add(done);
  };
  const server = version === 1 ? http.createServer(listener) : http2.createServer(listener);
  server.on('checkContinue', listener);
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket: net.Socket) => sockets.add(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    open,
    rejected,
    async [Symbol.asyncDispose]() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface Answer {
  readonly status: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

/** One HTTP/1.1 request, its path sent as written. */
export function call(port: number, method: string, path: string, token?: string, headers: http.OutgoingHttpHeaders = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path, agent: false, headers: token ? { authorization: `Bearer ${token}`, ...headers } : headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject).end();
  });
}

/** Writes `text` on one connection and gives all that comes back, until the server closes it or `waitMs` passes. */
export function raw(port: number, text: string, waitMs = 400): Promise<{ text: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    let got = '';
    const finish = (closed: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ text: got, closed });
    };
    const timer = setTimeout(() => finish(false), waitMs);
    socket.on('data', (chunk) => (got += chunk.toString('latin1')));
    socket.on('error', () => {}).on('close', () => finish(true));
  });
}

/** One HTTP/2 request. With `keepOpen` its headers don't end the stream, and the client never ends it. */
export function call2(session: http2.ClientHttp2Session, headers: http2.OutgoingHttpHeaders, keepOpen = false): Promise<Answer & { continued: boolean; rstCode: number }> {
  return new Promise((resolve, reject) => {
    const stream = session.request(headers, { endStream: !keepOpen });
    let answered: any = {};
    let body = '';
    let continued = false;
    stream.on('continue', () => (continued = true));
    stream.on('response', (h) => (answered = h));
    stream.on('data', (chunk) => (body += chunk));
    stream.on('error', reject);
    stream.on('close', () => resolve({ status: answered[':status'], headers: answered, body, continued, rstCode: stream.rstCode! }));
  });
}

/** The text of one HTTP/1.1 request, for `raw`. */
export const requestText = (method: string, path: string, ...headers: string[]) => [`${method} ${path} HTTP/1.1`, 'Host: a', ...headers, '', ''].join('\r\n');

export async function connected(port: number): Promise<http2.ClientHttp2Session> {
  const session = http2.connect(`http://127.0.0.1:${port}`);
  session.on('error', () => {});
  return session;
}

/** The headers every answer of the admin UI has. */
export function assertGuarded(answer: Pick<Answer, 'headers'>, connect = "'self'", cacheControl = 'no-store') {
  const { headers } = answer;
  assert.equal(headers['content-security-policy'], `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src ${connect}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  assert.deepEqual(
    ['x-frame-options', 'x-content-type-options', 'referrer-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'cache-control'].map((name) => headers[name]),
    ['DENY', 'nosniff', 'no-referrer', 'same-origin', 'same-origin', cacheControl],
  );
  assert.ok(!Object.keys(headers).some((name) => name.startsWith('access-control-') || name === 'set-cookie'));
}

/**
 * Two requests on one connection, the first held back until the client has gone: the second waits for its turn.
 * Checks that both calls of `handler` resolve.
 */
export async function assertSurvivesLeaving(handler: Handler, path: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let calls = 0;
  await using server = await serve(async (req, res) => {
    if (calls++ === 0) await released;
    await handler(req, res);
  });
  const until = async (done: () => boolean) => {
    const end = Date.now() + 2000;
    while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(done());
  };
  const socket = net.connect(server.port, '127.0.0.1');
  socket.on('error', () => {});
  socket.write(requestText('GET', path).repeat(2));
  await until(() => calls === 2);
  socket.destroy();
  await until(() => server.open.size === 1);
  release();
  await until(() => server.open.size === 0);
  assert.deepEqual(server.rejected, []);
}
