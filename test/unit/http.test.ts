import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import net from 'node:net';
import { createTokenCheck, type AuthenticateResult } from 'jwt-tenant-auth';
import { startLocalIssuer } from 'jwt-tenant-auth/local-issuer';
import type { SignInApp } from '../../src/index.ts';
import { memoryLogger, serve, call, call2, raw, type Answer } from '../support/http.ts';
import { ISSUER, TENANTS, callerWith, fakeTokenCheck, service } from '../support/service.ts';

const LONG = 'é'.repeat(600);
const answers: Record<string, AuthenticateResult> = {
  member: callerWith(['MEMBER']),
  long: { ok: false, outcome: 'unauthenticated', message: LONG },
  forbidden: { ok: false, outcome: 'notAllowed', message: LONG },
  malformed: { ok: false, outcome: 'badInput', message: 'Bad tenant.' },
  unnamed: { ok: false, outcome: 'tenantNotNamed', message: 'Name one.', tenants: [TENANTS[0]] },
  // Bodies of 1024 and 1025 bytes.
  fits: { ok: false, outcome: 'unauthenticated', message: 'a'.repeat(1010) },
  over: { ok: false, outcome: 'unauthenticated', message: 'a'.repeat(1011) },
  // Not iterable where it should be, so describing the service to them fails.
  broken: { ...callerWith(['MEMBER']), caller: { ...callerWith([]).caller, scopes: new Proxy([], { get: () => { throw Object.assign(new RangeError('secret detail'), { name: 'secret name' }); } }) } },
};
const policy = (connect: string) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src ${connect}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

function assertGuarded(answer: Answer, connect = "'self' https://example.eu.auth0.com", cacheControl = 'no-store') {
  const { headers } = answer;
  assert.equal(headers['content-security-policy'], policy(connect));
  assert.deepEqual(
    ['x-frame-options', 'x-content-type-options', 'referrer-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'cache-control'].map((name) => headers[name]),
    ['DENY', 'nosniff', 'no-referrer', 'same-origin', 'same-origin', cacheControl],
  );
  assert.ok(!Object.keys(headers).some((name) => name.startsWith('access-control-') || name === 'set-cookie'));
}

describe('what is served without a token', () => {
  it('is the files, the page at every address inside it, and how to sign in, with no token looked at', async () => {
    const tokenCheck = fakeTokenCheck(answers);
    await using server = await serve({ tokenCheck, signInApp: { issuer: ISSUER, clientId: 'app-1', clientSecret: 'x' } as SignInApp });
    const page = '<!doctype html><p>pagé</p>';
    for (const path of ['/admin', '/admin/', '/admin?x=/a.b', '/admin/bookings', '/admin/a.b/c', '/admin/index.html', '/admin//', '/admin/%2e%2e']) {
      const answer = await call(server.port, 'GET', path, 'throws');
      assert.deepEqual([answer.status, answer.headers['content-type'], answer.body], [200, 'text/html; charset=utf-8', page], path);
      assertGuarded(answer);
    }
    const script = await call(server.port, 'GET', '/admin/assets/main.js?v=1');
    assert.deepEqual([script.status, script.headers['content-type'], script.body], [200, 'text/javascript; charset=utf-8', '1']);
    assertGuarded(script, undefined, 'max-age=31536000, immutable');
    const head = await call(server.port, 'HEAD', '/admin/assets/main.js');
    assert.deepEqual([head.status, head.headers['cache-control']], [200, 'max-age=31536000, immutable']);
    // An address inside the page and a file that isn't there, both below assets/.
    assertGuarded(await call(server.port, 'GET', '/admin/assets/bookings'));
    assert.equal((await call(server.port, 'GET', '/admin/assets/none.js', 'none')).headers['cache-control'], 'no-store');
    const signIn = await call(server.port, 'GET', '/admin/sign-in.json');
    assert.equal(signIn.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(signIn.body), { app: { issuer: ISSUER, clientId: 'app-1', audience: 'https://rooms.example/', scopes: ['rooms:read', 'rooms:write', 'rooms:admin'] }, tokenByHand: false });
    assertGuarded(signIn);
    assert.equal(tokenCheck.calls, 1, 'only for the file that is not there');
  });
  it('lets browsers keep only the files whose own path starts with assets/', async () => {
    const file = { contentType: 'image/svg+xml', body: 'x' };
    await using server = await serve({ files: { 'index.html': file, 'icon.svg': file, 'other/assets/a.svg': file, 'assets/a.svg': file } });
    const cached = async (path: string) => (await call(server.port, 'GET', `/admin/${path}`)).headers['cache-control'];
    assert.deepEqual([await cached('icon.svg'), await cached('other/assets/a.svg'), await cached('assets/a.svg')], ['no-store', 'no-store', 'max-age=31536000, immutable']);
  });
  it('says when a token may be given by hand, and limits the page to the service with no app', async () => {
    await using server = await serve({ mode: 'development', signInApp: undefined });
    const answer = await call(server.port, 'GET', '/admin/sign-in.json');
    assert.deepEqual(JSON.parse(answer.body), { app: null, tokenByHand: true });
    assertGuarded(answer, "'self'");
  });
  it('is the files as they were at setup', async () => {
    const body = new TextEncoder().encode('one');
    const files = { 'index.html': { contentType: 'text/html', body } };
    await using server = await serve({ files });
    body.fill(0);
    files['index.html'].contentType = 'text/plain';
    const answer = await call(server.port, 'GET', '/admin/');
    assert.deepEqual([answer.body, answer.headers['content-type']], ['one', 'text/html']);
  });
});

describe('what needs a token', () => {
  const guarded: [string, string][] = [['GET', '/admin/description.json'], ['GET', '/admin/none.js'], ['GET', '/admin/Sign-in.json'], ['GET', '/admin/assets/../sign-in.json'], ['GET', '/other'], ['POST', '/admin'], ['OPTIONS', '/admin/sign-in.json'], ['DELETE', '/admin/none.js'], ['GET', 'http://127.0.0.1/admin']];
  it('refuses everyone else the same way on every path and method', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers), logger: memoryLogger() });
    const refusals: [string | undefined, number, unknown][] = [
      [undefined, 401, { message: 'No good token.' }],
      ['long', 401, { message: 'A valid bearer token is required.' }],
      ['forbidden', 403, { message: LONG }],
      ['malformed', 400, { message: 'Bad tenant.' }],
      ['unnamed', 400, { message: 'Name one.', tenants: [TENANTS[0]] }],
      ['throws', 500, { message: 'Unexpected error.' }],
    ];
    for (const [token, status, body] of refusals) {
      for (const [method, path] of guarded) {
        const answer = await call(server.port, method, path, token);
        assert.deepEqual([answer.status, JSON.parse(answer.body), answer.headers['content-type']], [status, body, 'application/json'], `${token} ${method} ${path}`);
        assert.equal(answer.headers['www-authenticate'], status === 401 ? 'Bearer' : undefined);
        assert.equal(answer.headers.connection, 'close');
        assertGuarded(answer);
      }
    }
  });
  it('keeps the body of a 401 to 1 KiB', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers) });
    const bodies = await Promise.all(['fits', 'over'].map(async (token) => (await call(server.port, 'GET', '/admin/description.json', token)).body));
    assert.deepEqual([bodies[0]!.length, JSON.parse(bodies[1]!).message], [1024, 'A valid bearer token is required.']);
  });
  it('logs a check that fails', async () => {
    const logger = memoryLogger();
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers), logger });
    await call(server.port, 'GET', '/admin/description.json', 'throws');
    assert.deepEqual(logger.entries.map((e) => [e.level, e.message]), [['error', 'authenticate failed']]);
  });
  it('gives a caller 404, 405 or the description', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers) });
    for (const [method, path] of guarded.slice(1)) {
      const answer = await call(server.port, method, path, 'member');
      assert.deepEqual([answer.status, answer.body, answer.headers.allow], method === 'GET' ? [404, '', undefined] : [405, '', 'GET, HEAD'], `${method} ${path}`);
      assertGuarded(answer);
    }
    const answer = await call(server.port, 'GET', '/admin/description.json', 'member');
    assert.deepEqual([answer.status, answer.headers['content-type'], JSON.parse(answer.body).name], [200, 'application/json', 'rooms']);
    assertGuarded(answer);
  });
  it('works with the real token check', async () => {
    const issuer = await startLocalIssuer({ mode: 'test' });
    try {
      const audience = 'https://rooms.example/';
      const tokenCheck = createTokenCheck({ mode: 'test', audience, trustedIssuers: [issuer.trustedIssuer] });
      await using server = await serve({ mode: 'test', audience, tokenCheck, signInApp: { issuer: issuer.trustedIssuer.issuer, clientId: 'a' } });
      const token = (tenants: Record<string, string[]>, aud = audience) => issuer.issueToken({ audience: aud, userId: TENANTS[1], tenants, scopes: ['rooms:read'] });
      const good = await call(server.port, 'GET', '/admin/description.json', await token({ [TENANTS[0]]: ['ADMIN'] }));
      assert.deepEqual(JSON.parse(good.body).operations.map((o: any) => o.name), ['room', 'site']);
      const several = await call(server.port, 'GET', '/admin/description.json', await token({ [TENANTS[0]]: ['ADMIN'], [TENANTS[1]]: [] }));
      assert.deepEqual([several.status, JSON.parse(several.body).tenants], [400, [...TENANTS]]);
      assert.equal((await call(server.port, 'GET', '/admin/description.json', await token({ [TENANTS[0]]: [] }, 'https://other.example/'))).status, 401);
    } finally {
      await issuer.close();
    }
  });
});

describe('a HEAD', () => {
  it('is answered as a GET without its body', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers) });
    for (const [path, token] of [['/admin/'], ['/admin/sign-in.json'], ['/admin/description.json', 'member'], ['/admin/description.json'], ['/admin/no.js', 'member']] as const) {
      const [get, head] = [await call(server.port, 'GET', path, token), await call(server.port, 'HEAD', path, token)];
      const { date: _, ...expected } = get.headers;
      const { date: __, ...got } = head.headers;
      assert.deepEqual([head.status, got, head.body], [get.status, expected, '']);
    }
  });
});

describe('a request’s body, on HTTP/1.1', () => {
  const head = (method: string, path: string, ...headers: string[]) => [`${method} ${path} HTTP/1.1`, 'Host: a', ...headers, '', ''].join('\r\n');
  it('is never waited for: the answer comes from the headers, and the connection closes', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers) });
    for (const body of ['Content-Length: 9', 'Transfer-Encoding: chunked']) {
      for (const [method, path, status] of [['GET', '/admin/', 200], ['GET', '/admin/sign-in.json', 200], ['POST', '/admin', 405], ['GET', '/admin/description.json', 200]] as const) {
        const { text, closed } = await raw(server.port, head(method, path, 'Authorization: Bearer member', 'Expect: 100-continue', body));
        assert.ok(text.startsWith(`HTTP/1.1 ${status} `), text);
        assert.ok(!text.includes('100 Continue') && /\r\nconnection: close\r\n/i.test(text) && closed);
      }
    }
    assert.deepEqual([server.open.size, server.rejected], [0, []]);
  });
  it('answers requests waiting on one connection in order, with no warning from Node', async () => {
    const warnings: Error[] = [];
    const warned = (warning: Error) => void warnings.push(warning);
    process.on('warning', warned);
    try {
      await using server = await serve();
      const { text } = await raw(server.port, head('GET', '/admin/').repeat(9));
      assert.equal(text.match(/HTTP\/1\.1 200/g)?.length, 9);
      assert.deepEqual(warnings, []);
    } finally {
      process.off('warning', warned);
    }
  });
  it('keeps the connection of a request without one, and closes it after a refusal, running nothing behind it', async () => {
    const tokenCheck = fakeTokenCheck(answers);
    await using server = await serve({ tokenCheck });
    const kept = await raw(server.port, head('POST', '/admin', 'Authorization: Bearer member', 'Content-Length: 0') + head('GET', '/admin/'));
    assert.deepEqual([kept.text.match(/HTTP\/1\.1 \d+/g), kept.closed], [['HTTP/1.1 405', 'HTTP/1.1 200'], false]);
    tokenCheck.calls = 0;
    const refused = await raw(server.port, head('GET', '/admin/description.json') + head('GET', '/admin/description.json', 'Authorization: Bearer member'));
    assert.deepEqual([refused.text.match(/HTTP\/1\.1 \d+/g), refused.closed, tokenCheck.calls], [['HTTP/1.1 401'], true, 1]);
    assert.equal(server.open.size, 0, 'the one behind it is dealt with too');
  });
});

describe('over HTTP/2', () => {
  const connected = async (port: number) => {
    const session = http2.connect(`http://127.0.0.1:${port}`);
    session.on('error', () => {});
    return session;
  };
  it('answers alike, and ends only the stream of a request with a body or a refusal', async () => {
    await using server = await serve({ tokenCheck: fakeTokenCheck(answers) }, 2);
    const session = await connected(server.port);
    const authorization = 'Bearer member';
    for (const method of ['GET', 'HEAD']) {
      const plain = await call2(session, { ':method': method, ':path': '/admin/' });
      assert.deepEqual([plain.status, plain.body.length > 0, plain.headers.connection], [200, method === 'GET', undefined]);
      assertGuarded(plain);
      // The client never ends these, so only the server can end the stream.
      const withBody = await call2(session, { ':method': method, ':path': '/admin/description.json', authorization, expect: '100-continue' }, true);
      assert.deepEqual([withBody.status, withBody.continued, withBody.rstCode], [200, false, 0]);
      const refused = await call2(session, { ':method': method, ':path': '/admin/description.json' }, true);
      assert.deepEqual([refused.status, refused.headers['www-authenticate']], [401, 'Bearer']);
      assertGuarded(refused);
    }
    const posted = await call2(session, { ':method': 'POST', ':path': '/admin', authorization }, true);
    assert.deepEqual([posted.status, posted.headers.allow], [405, 'GET, HEAD']);
    assert.equal(session.destroyed, false);
    assert.deepEqual([server.open.size, server.rejected], [0, []]);
    session.destroy();
  });
});

describe('a failure of its own', () => {
  it('is a 500 like the token check’s, logged once with the class of the error only', async () => {
    for (const version of [1, 2] as const) {
      const logger = memoryLogger();
      await using server = await serve({ tokenCheck: fakeTokenCheck(answers), logger }, version);
      let answer: Answer;
      if (version === 1) answer = await call(server.port, 'GET', '/admin/description.json', 'broken');
      else {
        const session = http2.connect(`http://127.0.0.1:${server.port}`);
        answer = await call2(session, { ':path': '/admin/description.json', authorization: 'Bearer broken' }, true);
        session.destroy();
      }
      assert.deepEqual([answer.status, JSON.parse(answer.body)], [500, { message: 'Unexpected error.' }]);
      assertGuarded(answer);
      assert.deepEqual(logger.entries, [{ level: 'error', message: 'the admin UI surface failed', details: { error: 'RangeError' } }]);
      assert.deepEqual(server.rejected, []);
    }
  });
  it('never rejects, whatever the logger does or when the client leaves', async () => {
    const throwing = { error: () => { throw new Error('x'); }, warn: () => { throw new Error('x'); } };
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const slow = { ...fakeTokenCheck(answers), authenticate: async () => (await released, callerWith(['MEMBER'])) };
    await using failing = await serve({ tokenCheck: fakeTokenCheck(answers), logger: throwing });
    for (const token of ['broken', 'throws']) assert.equal((await call(failing.port, 'GET', '/admin/description.json', token)).status, 500);
    await using leaving = await serve({ tokenCheck: slow, logger: throwing });
    const socket = net.connect(leaving.port, '127.0.0.1');
    socket.write('GET /admin/description.json HTTP/1.1\r\nHost: a\r\n\r\n'.repeat(2));
    while (leaving.open.size < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    socket.destroy();
    const until = Date.now() + 2000;
    while (leaving.open.size > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    assert.deepEqual([leaving.open.size, failing.rejected, leaving.rejected], [0, [], []]);
  });
});

it('describes each caller at the same time as another without mixing them up', async () => {
  const roles = service.roles.map((role) => role.name);
  await using server = await serve({ tokenCheck: fakeTokenCheck(Object.fromEntries(roles.map((role) => [role, callerWith([role])]))) });
  const got = await Promise.all(roles.flatMap((role) => [role, role]).map(async (role) => [role, JSON.parse((await call(server.port, 'GET', '/admin/description.json', role)).body).operations.map((o: any) => o.name)] as const));
  for (const [role, names] of got) assert.deepEqual(names, service.operations.filter((o) => o.roles.includes(role)).map((o) => o.name));
});
