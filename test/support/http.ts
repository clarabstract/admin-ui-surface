import http from 'node:http';
import http2 from 'node:http2';
import net, { type AddressInfo } from 'node:net';
import { createAdminUiSurface, type AdminUiSurface, type AdminUiSurfaceOptions } from '../../src/index.ts';
import { options } from './service.ts';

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

/** The surface behind Node's server, given `request` and `checkContinue` events as the host gives them. */
export async function serve(over: Partial<AdminUiSurfaceOptions> = {}, version: 1 | 2 = 1, surface: AdminUiSurface = createAdminUiSurface(options(over))): Promise<Listening> {
  const open = new Set<Promise<void>>();
  const rejected: unknown[] = [];
  const listener = (req: any, res: any) => {
    const done = surface.handle(req, res).catch((error) => void rejected.push(error)).finally(() => open.delete(done));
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
export function call(port: number, method: string, path: string, token?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path, agent: false, headers: token ? { authorization: `Bearer ${token}` } : {} }, (res) => {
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
