import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createAdminUiPage, type AdminUiPageOptions, type PageFiles, type SignInApp } from '../../src/index.ts';
import { memoryLogger, serve, call, call2, raw, connected, requestText, assertGuarded, assertSurvivesLeaving, type Handler } from '../support/http.ts';
import { ISSUER, pageOptions } from '../support/service.ts';

const WITH_ISSUER = "'self' https://example.eu.auth0.com";
const IMMUTABLE = 'max-age=31536000, immutable';
const PAGE = '<!doctype html><p>pagé</p>';

function pageHandler(over: Partial<AdminUiPageOptions> = {}): Handler {
  const page = createAdminUiPage(pageOptions(over));
  return (req, res) => page.handle(req, res);
}
/** The headers two answers have to share. */
const comparable = ({ date: _, 'content-length': __, ...headers }: Record<string, unknown>) => headers;

describe('what the page gives', () => {
  it('is the files, and index.html at every address inside the page, whatever token comes along', async () => {
    await using server = await serve(pageHandler());
    for (const path of ['/admin', '/admin/', '/admin?x=/a.b', '/admin/bookings', '/admin/a.b/c', '/admin/index.html', '/admin//', '/admin/%2e%2e', '/admin/assets/bookings']) {
      const answer = await call(server.port, 'GET', path, 'nonsense');
      assert.deepEqual([answer.status, answer.headers['content-type'], answer.body], [200, 'text/html; charset=utf-8', PAGE], path);
      assertGuarded(answer, WITH_ISSUER, 'no-cache');
    }
    const script = await call(server.port, 'GET', '/admin/assets/main.js?v=1');
    assert.deepEqual([script.status, script.headers['content-type'], script.body], [200, 'text/javascript; charset=utf-8', '1']);
    assertGuarded(script, WITH_ISSUER, IMMUTABLE);
  });
  it('is how to sign in', async () => {
    const signInApp = { issuer: ISSUER, clientId: 'app-1', clientSecret: 'x' } as SignInApp;
    await using server = await serve(pageHandler({ signInApp }));
    const answer = await call(server.port, 'GET', '/admin/sign-in.json?x=1');
    assert.deepEqual([answer.status, answer.headers['content-type'], answer.headers.etag], [200, 'application/json', undefined]);
    assert.deepEqual(JSON.parse(answer.body), { app: { issuer: ISSUER, clientId: 'app-1', audience: 'https://rooms.example/', scopes: ['rooms:read', 'rooms:write', 'rooms:admin', 'offline_access'] }, tokenByHand: false });
    assertGuarded(answer, WITH_ISSUER);
  });
  it('lets the page call the issuer’s origin only when there is an app, and takes a token by hand outside production', async () => {
    const cases = [
      [{ mode: 'development', signInApp: undefined }, "'self'"],
      [{ mode: 'test', signInApp: { issuer: 'http://127.0.0.1:9/', clientId: 'a' } }, "'self' http://127.0.0.1:9"],
    ] as const;
    for (const [over, connect] of cases) {
      await using server = await serve(pageHandler(over));
      const answer = await call(server.port, 'GET', '/admin/sign-in.json');
      const { app, tokenByHand } = JSON.parse(answer.body);
      assert.deepEqual([app === null, tokenByHand], [over.signInApp === undefined, true]);
      assertGuarded(answer, connect);
    }
  });
  it('lets browsers keep only the files whose own path starts with assets/, and gives only the others an ETag', async () => {
    const file = { contentType: 'image/svg+xml', body: 'x' };
    await using server = await serve(pageHandler({ files: { 'index.html': file, 'icon.svg': file, 'other/assets/a.svg': file, 'assets/a.svg': file } }));
    for (const [path, kept] of [['icon.svg', false], ['other/assets/a.svg', false], ['index.html', false], ['assets/a.svg', true]] as const) {
      const { headers } = await call(server.port, 'GET', `/admin/${path}`);
      assert.deepEqual([headers['cache-control'], headers.etag === undefined], [kept ? IMMUTABLE : 'no-cache', kept], path);
    }
  });
  it('is the files as they were at setup', async () => {
    const body = new TextEncoder().encode('one');
    const files = { 'index.html': { contentType: 'text/html', body } };
    await using server = await serve(pageHandler({ files }));
    body.fill(0);
    files['index.html'].contentType = 'text/plain';
    const answer = await call(server.port, 'GET', '/admin/');
    assert.deepEqual([answer.body, answer.headers['content-type']], ['one', 'text/html']);
  });
  it('is a 500, logged, for any other path or method', async () => {
    const logger = memoryLogger();
    await using server = await serve(pageHandler({ logger }));
    const requests = [...['/', '/other', '/adminx', '/Admin', '/admin/none.js', '/admin/description.json', '/admin/Sign-in.json', '/admin/assets/../sign-in.json', '/admin/assets/none.js', 'http://127.0.0.1/admin', 'http://127.0.0.1/admin/sign-in.json'].map((path) => ['GET', path]), ...['POST', 'PUT', 'DELETE', 'OPTIONS'].map((method) => [method, '/admin']), ['POST', '/admin/sign-in.json'], ['HEAD', '/other']] as [string, string][];
    for (const [method, path] of requests) {
      logger.entries.length = 0;
      const answer = await call(server.port, method, path);
      assert.deepEqual([answer.status, answer.headers['content-type'], answer.headers.connection], [500, 'application/json', 'close'], `${method} ${path}`);
      if (method !== 'HEAD') assert.deepEqual(JSON.parse(answer.body), { message: 'Unexpected error.' });
      assertGuarded(answer, WITH_ISSUER);
      assert.deepEqual(logger.entries.map((e) => [e.level, Object.keys(e.details!)]), [['error', ['error']]], `${method} ${path}`);
    }
    assert.deepEqual(server.rejected, []);
  });
  it('ignores a Range', async () => {
    await using server = await serve(pageHandler());
    for (const [path, body] of [['/admin/', PAGE], ['/admin/assets/main.js', '1']] as const) {
      const answer = await call(server.port, 'GET', path, undefined, { range: 'bytes=0-0' });
      assert.deepEqual([answer.status, answer.body, answer.headers['content-range']], [200, body, undefined]);
    }
  });
  it('answers a HEAD as a GET without its body', async () => {
    await using server = await serve(pageHandler());
    for (const path of ['/admin/', '/admin/assets/main.js', '/admin/sign-in.json', '/admin/no.js']) {
      const [get, head] = [await call(server.port, 'GET', path), await call(server.port, 'HEAD', path)];
      const { date: _, ...expected } = get.headers;
      const { date: __, ...got } = head.headers;
      assert.deepEqual([head.status, got, head.body], [get.status, expected, ''], path);
    }
  });
});

describe('the ETag', () => {
  const etagOf = async (over: Partial<AdminUiPageOptions>, path = '/admin/') => {
    await using server = await serve(pageHandler(over));
    return (await call(server.port, 'GET', path)).headers.etag!;
  };
  it('depends on the body, the content type and the policy only', async (t) => {
    const files = (body: string, contentType = 'text/html'): PageFiles => ({ 'index.html': { contentType, body }, 'copy.html': { contentType, body } });
    const first = await etagOf({ files: files('a') });
    assert.match(first, /^"[^"]*"$/);
    t.mock.method(performance, 'now', () => 5e9);
    t.mock.method(Date, 'now', () => 0);
    const same = [
      await etagOf({ files: files('a') }),
      await etagOf({ files: files('a') }, '/admin/bookings?x'),
      await etagOf({ files: files('a') }, '/admin/copy.html'),
      await etagOf({ files: files('a'), audience: 'other', signInApp: { issuer: ISSUER, clientId: 'other' } }),
    ];
    assert.deepEqual(same, same.map(() => first));
    const changed = [
      await etagOf({ files: files('b') }),
      await etagOf({ files: files('a', 'text/plain') }),
      await etagOf({ files: files('a'), mode: 'test', signInApp: undefined }),
    ];
    assert.equal(new Set([first, ...changed]).size, 4);
  });
  it('gets a 304 with the same headers and no body when If-None-Match matches it', async () => {
    await using server = await serve(pageHandler());
    const full = await call(server.port, 'GET', '/admin/bookings');
    const etag = full.headers.etag!;
    for (const match of [etag, `"a", ${etag}`, `W/${etag}`, `"a",W/${etag}, "b"`, '*']) {
      for (const method of ['GET', 'HEAD']) {
        const answer = await call(server.port, method, '/admin/bookings', undefined, { 'if-none-match': match });
        assert.deepEqual([answer.status, answer.body, comparable(answer.headers)], [304, '', comparable(full.headers)], `${method} ${match}`);
      }
    }
    for (const match of ['"a"', 'W/"a", "b"', '']) assert.equal((await call(server.port, 'GET', '/admin/bookings', undefined, { 'if-none-match': match })).status, 200, match);
    const kept = await raw(server.port, requestText('GET', '/admin/', `If-None-Match: ${etag}`) + requestText('GET', '/admin/sign-in.json'));
    assert.deepEqual([kept.text.match(/HTTP\/1\.1 \d+/g), kept.closed], [['HTTP/1.1 304', 'HTTP/1.1 200'], false]);
  });
});

describe('the limit on page files', () => {
  const MIB = 1048576;
  const file = (bytes: number) => ({ contentType: 'text/plain', body: 'a'.repeat(bytes) });
  const files: PageFiles = { 'index.html': file(1000), 'big.txt': file(MIB), 'assets/tiny.txt': file(1), 'tiny.txt': file(1) };
  const START = 123456;

  /** A page set up at `START` on a clock the test moves. */
  async function limited(t: TestContext) {
    const clock = { now: START };
    t.mock.method(performance, 'now', () => clock.now);
    const logger = memoryLogger();
    const server = await serve(pageHandler({ files, logger }));
    const get = (path: string, method = 'GET', headers = {}) => call(server.port, method, `/admin/${path}`, undefined, headers);
    const big = async (times: number) => {
      const statuses = [];
      for (let i = 0; i < times; i++) statuses.push((await get('big.txt')).status);
      return statuses;
    };
    return { clock, logger, server, get, big };
  }

  it('counts every 200 to a GET, and no 304, HEAD or sign-in details', async (t) => {
    const { server, get, big } = await limited(t);
    await using _ = server;
    const { etag } = (await get('big.txt', 'HEAD')).headers;
    for (let i = 0; i < 6; i++) {
      assert.equal((await get('big.txt', 'HEAD')).status, 200);
      assert.equal((await get('big.txt', 'GET', { 'if-none-match': etag })).status, 304);
      assert.equal((await get('sign-in.json')).status, 200);
    }
    // Exactly the limit fits.
    assert.deepEqual(await big(5), [200, 200, 200, 200, 503]);
  });
  it('counts a file whole, however little the client takes', async (t) => {
    const { server, get } = await limited(t);
    await using _ = server;
    for (let i = 0; i < 4; i++) {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect(server.port, '127.0.0.1', () => socket.write(requestText('GET', '/admin/big.txt')));
        socket.once('data', () => socket.destroy()).on('error', reject).on('close', () => resolve());
      });
    }
    assert.equal((await get('tiny.txt')).status, 503);
  });
  it('is used up by the first file that does not fit, and then sends only index.html', async (t) => {
    const { clock, logger, server, get, big } = await limited(t);
    await using _ = server;
    const { etag } = (await get('big.txt', 'HEAD')).headers;
    await get('');
    assert.deepEqual(await big(3), [200, 200, 200]);
    // A HEAD is told what a GET would get, and takes nothing.
    assert.equal((await get('big.txt', 'HEAD')).status, 503);
    assert.equal((await get('tiny.txt')).status, 200);
    assert.equal(logger.entries.length, 0);
    clock.now = START + 100_000;
    assert.deepEqual(await big(2), [503, 503]);
    for (const path of ['tiny.txt', 'assets/tiny.txt', 'big.txt']) {
      for (const method of ['GET', 'HEAD']) {
        const answer = await get(path, method);
        assert.deepEqual([answer.status, answer.headers['retry-after'], answer.headers['content-type'], answer.headers.etag], [503, '500', 'text/plain; charset=utf-8', undefined], `${method} ${path}`);
        assert.ok(method === 'HEAD' ? answer.body === '' : answer.body.length > 0 && Buffer.byteLength(answer.body) <= 1024);
        assertGuarded(answer, WITH_ISSUER);
      }
    }
    for (const path of ['', 'index.html', 'bookings']) {
      for (let i = 0; i < 2; i++) assert.deepEqual([(await get(path)).status, (await get(path)).body.length], [200, 1000], path);
    }
    assert.equal((await call(server.port, 'GET', '/admin')).status, 200);
    assert.equal((await get('big.txt', 'GET', { 'if-none-match': etag })).status, 304);
    assert.equal((await get('sign-in.json')).status, 200);
    const kept = await raw(server.port, requestText('GET', '/admin/tiny.txt') + requestText('GET', '/admin/'));
    assert.deepEqual([kept.text.match(/HTTP\/1\.1 \d+/g), kept.closed], [['HTTP/1.1 503', 'HTTP/1.1 200'], false]);
    assert.deepEqual(logger.entries.map((e) => [e.level, e.details]), [['warn', { code: 'page_file_limit' }]]);
  });
  it('still sends index.html when that is the file that does not fit', async (t) => {
    const { logger, server, get, big } = await limited(t);
    await using _ = server;
    await big(4);
    assert.equal((await get('')).status, 200);
    assert.equal((await get('tiny.txt')).status, 503);
    assert.deepEqual(logger.entries.map((e) => e.level), ['warn']);
  });
  it('starts each window at 0, one following another from the setup', async (t) => {
    const { clock, server, get, big } = await limited(t);
    await using _ = server;
    assert.deepEqual(await big(5), [200, 200, 200, 200, 503]);
    clock.now = START + 599_999;
    assert.equal((await get('tiny.txt')).headers['retry-after'], '1');
    clock.now = START + 600_000;
    assert.deepEqual(await big(5), [200, 200, 200, 200, 503]);
    clock.now = START + 1_850_000;
    assert.deepEqual(await big(5), [200, 200, 200, 200, 503]);
    assert.equal((await get('tiny.txt')).headers['retry-after'], '550');
  });
});

describe('a request’s body and connection', () => {
  it('is never waited for on HTTP/1.1: the answer comes from the headers, and the connection closes', async () => {
    await using server = await serve(pageHandler());
    for (const body of ['Content-Length: 9', 'Transfer-Encoding: chunked']) {
      for (const [method, path, status] of [['GET', '/admin/', 200], ['HEAD', '/admin/assets/main.js', 200], ['GET', '/admin/sign-in.json', 200], ['GET', '/admin/', 304], ['POST', '/admin', 500]] as const) {
        const { text, closed } = await raw(server.port, requestText(method, path, 'Expect: 100-continue', body, ...(status === 304 ? ['If-None-Match: *'] : [])));
        assert.ok(text.startsWith(`HTTP/1.1 ${status} `), text);
        assert.ok(!text.includes('100 Continue') && /\r\nconnection: close\r\n/i.test(text) && closed, text);
      }
    }
    assert.deepEqual([server.open.size, server.rejected], [0, []]);
  });
  it('keeps the connection otherwise, and answers requests waiting on it in order, with no warning from Node', async () => {
    const warnings: Error[] = [];
    const warned = (warning: Error) => void warnings.push(warning);
    process.on('warning', warned);
    try {
      await using server = await serve(pageHandler());
      const { text, closed } = await raw(server.port, (requestText('GET', '/admin/', 'Content-Length: 0') + requestText('HEAD', '/admin/sign-in.json')).repeat(4));
      assert.deepEqual([text.match(/HTTP\/1\.1 200/g)?.length, closed, warnings], [8, false, []]);
      const after = await raw(server.port, requestText('GET', '/other') + requestText('GET', '/admin/'));
      assert.deepEqual([after.text.match(/HTTP\/1\.1 \d+/g), after.closed], [['HTTP/1.1 500'], true]);
      assert.equal(server.open.size, 0);
    } finally {
      process.off('warning', warned);
    }
  });
  it('may be left by the client before it is answered', async () => {
    await assertSurvivesLeaving(pageHandler(), '/admin/');
  });
  it('answers alike over HTTP/2, ending only the stream', async () => {
    await using server = await serve(pageHandler(), 2);
    const session = await connected(server.port);
    for (const method of ['GET', 'HEAD']) {
      for (const keepOpen of [false, true]) {
        // With `keepOpen` the client never ends the stream, so only the server can.
        const answer = await call2(session, { ':method': method, ':path': '/admin/', ...(keepOpen ? { expect: '100-continue' } : {}) }, keepOpen);
        assert.deepEqual([answer.status, answer.body, answer.continued, answer.rstCode, answer.headers.connection], [200, method === 'GET' ? PAGE : '', false, 0, undefined]);
        assertGuarded(answer, WITH_ISSUER, 'no-cache');
        const unchanged = await call2(session, { ':method': method, ':path': '/admin/', 'if-none-match': answer.headers.etag as string }, keepOpen);
        assert.deepEqual([unchanged.status, unchanged.body], [304, '']);
        assertGuarded(unchanged, WITH_ISSUER, 'no-cache');
      }
    }
    const wrong = await call2(session, { ':method': 'POST', ':path': '/admin' }, true);
    assert.equal(wrong.status, 500);
    assertGuarded(wrong, WITH_ISSUER);
    assert.equal(session.destroyed, false);
    assert.deepEqual([server.open.size, server.rejected], [0, []]);
    session.destroy();
  });
});

describe('a failure of its own', () => {
  it('is a 500, logged once with the class of the error only', async (t) => {
    const logger = memoryLogger();
    let broken = false;
    t.mock.method(performance, 'now', () => {
      if (broken) throw Object.assign(new RangeError('secret detail'), { name: 'secret name' });
      return 0;
    });
    const handler = pageHandler({ logger });
    await using server = await serve(handler);
    broken = true;
    const answer = await call(server.port, 'GET', '/admin/');
    broken = false;
    assert.deepEqual([answer.status, JSON.parse(answer.body), answer.headers.connection], [500, { message: 'Unexpected error.' }, 'close']);
    assertGuarded(answer, WITH_ISSUER);
    assert.deepEqual(logger.entries.map((e) => [e.level, e.details]), [['error', { error: 'RangeError' }]]);
    assert.ok(!JSON.stringify(logger.entries).includes('secret'));
  });
  it('never rejects, whatever the logger does', async () => {
    const throwing = { error: () => { throw new Error('x'); }, warn: () => { throw new Error('x'); } };
    await using server = await serve(pageHandler({ logger: throwing }));
    assert.equal((await call(server.port, 'GET', '/other')).status, 500);
    assert.deepEqual(server.rejected, []);
  });
});
