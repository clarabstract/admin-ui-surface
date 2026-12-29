import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { callerOrRefusal, createTokenCheck } from 'jwt-tenant-auth';
import { startLocalIssuer } from 'jwt-tenant-auth/local-issuer';
import { headersOf } from 'node-http-refusal';
import { answerAdminRefusal, createAdminUiSurface, type AdminUiSurfaceOptions, type HostDecision } from '../../src/index.ts';
import { memoryLogger, serve, call, call2, raw, connected, requestText, assertGuarded, assertSurvivesLeaving, type Handler } from '../support/http.ts';
import { TENANTS, callerWith, service, surfaceOptions } from '../support/service.ts';

const LONG = 'é'.repeat(600);
const NAMES = { [TENANTS[0]]: 'Home' };
const answers: Record<string, HostDecision> = {
  member: callerWith(['MEMBER']),
  none: { ok: false, outcome: 'unauthenticated', message: 'No good token.' },
  long: { ok: false, outcome: 'unauthenticated', message: LONG },
  forbidden: { ok: false, outcome: 'notAllowed', message: LONG },
  malformed: { ok: false, outcome: 'badInput', message: 'Bad tenant.' },
  unnamed: { ok: false, outcome: 'tenantNotNamed', message: 'Name one.', tenants: TENANTS },
  named: { ok: false, outcome: 'tenantNotNamed', message: 'Name one.', tenants: TENANTS, tenantNames: NAMES },
  failed: { ok: false, outcome: 'internal' },
  // Bodies of 1024 and 1025 bytes.
  fits: { ok: false, outcome: 'unauthenticated', message: 'a'.repeat(1010) },
  over: { ok: false, outcome: 'unauthenticated', message: 'a'.repeat(1011) },
  // Not iterable where it should be, so describing the service to them fails.
  broken: { ...callerWith(['MEMBER']), caller: { ...callerWith([]).caller, scopes: new Proxy([], { get: () => { throw Object.assign(new RangeError('secret detail'), { name: 'secret name' }); } }) } },
};
const tokenOf = (req: any) => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? 'none';

/** The surface as a host mounts it, the token naming the decision. */
function surfaceHandler(over: Partial<AdminUiSurfaceOptions> = {}): Handler {
  const surface = createAdminUiSurface(surfaceOptions(over));
  return (req, res) => surface.handle(req, res, answers[tokenOf(req)]!);
}
const refusalHandler: Handler = (req, res) => answerAdminRefusal(req, res, answers[tokenOf(req)] as never);

const DESCRIPTION = '/admin/description.json';
const others: [string, string][] = [['GET', '/admin/none.js'], ['GET', '/admin/sign-in.json'], ['GET', '/admin'], ['GET', '/admin/Description.json'], ['GET', '/admin/assets/../description.json'], ['GET', '/other'], ['GET', 'http://127.0.0.1/admin/description.json'], ['POST', DESCRIPTION], ['OPTIONS', '/admin'], ['DELETE', '/admin/none.js']];
const refusals: [string, number, string][] = [
  ['none', 401, 'No good token.'],
  ['long', 401, 'A valid bearer token is required.'],
  ['forbidden', 403, LONG],
  ['malformed', 400, 'Bad tenant.'],
  ['unnamed', 400, 'Name one.'],
  ['named', 400, 'Name one.'],
  ['failed', 500, 'Unexpected error.'],
];

describe('the surface', () => {
  it('gives a caller the description, 404 or 405, and keeps the connection', async () => {
    await using server = await serve(surfaceHandler());
    for (const [method, path] of others) {
      const answer = await call(server.port, method, path, 'member');
      assert.deepEqual([answer.status, answer.body, answer.headers.allow], method === 'GET' ? [404, '', undefined] : [405, '', 'GET, HEAD'], `${method} ${path}`);
      assertGuarded(answer);
    }
    for (const path of [DESCRIPTION, `${DESCRIPTION}?x=1`]) {
      const answer = await call(server.port, 'GET', path, 'member');
      const body = JSON.parse(answer.body);
      assert.deepEqual([answer.status, answer.headers['content-type'], body.name, body.tenantId], [200, 'application/json', 'rooms', TENANTS[0]]);
      assertGuarded(answer);
    }
    const kept = await raw(server.port, ['POST', 'GET'].map((method) => requestText(method, '/admin', 'Authorization: Bearer member', 'Content-Length: 0')).join('') + requestText('GET', DESCRIPTION, 'Authorization: Bearer member'));
    assert.deepEqual([kept.text.match(/HTTP\/1\.1 \d+/g), kept.closed], [['HTTP/1.1 405', 'HTTP/1.1 404', 'HTTP/1.1 200'], false]);
  });
  it('refuses on every path and method as answerAdminRefusal does, with the tenants only for reading the description', async () => {
    const logger = memoryLogger();
    await using server = await serve(surfaceHandler({ logger }));
    for (const [token, status, message] of refusals) {
      for (const [method, path] of [...others, ['GET', DESCRIPTION], ['HEAD', DESCRIPTION], ['HEAD', '/admin']] as const) {
        const answer = await call(server.port, method, path, token);
        const choosing = path === DESCRIPTION && method !== 'POST' && (token === 'unnamed' || token === 'named');
        const body = { message, ...(choosing ? { tenants: TENANTS } : {}), ...(choosing && token === 'named' ? { tenantNames: NAMES } : {}) };
        const at = `${token} ${method} ${path}`;
        assert.deepEqual([answer.status, answer.headers['content-type'], answer.headers['www-authenticate'], answer.headers.connection], [status, 'application/json', status === 401 ? 'Bearer' : undefined, 'close'], at);
        if (method === 'HEAD') assert.equal(answer.body, '', at);
        else assert.deepEqual(JSON.parse(answer.body), body, at);
        assertGuarded(answer);
      }
    }
    assert.deepEqual(logger.entries, [], 'a failed check is the host’s to log');
  });
  it('answers anything that is no decision with a 500, and logs it', async () => {
    const { caller } = callerWith(['MEMBER']);
    // A check nobody waited for counts too, whatever it would give.
    const bad: unknown[] = [Promise.resolve(callerWith(['MEMBER'])), new Promise(() => {}), undefined, null, 'member', {}, { ok: true }, { ok: true, caller: null, tenants: TENANTS }, { ok: true, caller }, { ok: true, caller: { ...caller, scopes: 'rooms:read' }, tenants: TENANTS }, { ok: 'true', caller, tenants: TENANTS }, { ok: false }, { ok: false, outcome: 'other', message: 'x' }, { ok: false, outcome: 'unauthenticated' }, { ok: false, outcome: 'tenantNotNamed', message: 'x' }];
    const logger = memoryLogger();
    const surface = createAdminUiSurface(surfaceOptions({ logger }));
    let given: unknown;
    await using server = await serve((req, res) => surface.handle(req, res, given as never));
    for (given of bad) {
      for (const [method, path] of [['GET', DESCRIPTION], ['POST', '/admin']] as const) {
        logger.entries.length = 0;
        const answer = await call(server.port, method, path);
        assert.deepEqual([answer.status, JSON.parse(answer.body), answer.headers.connection], [500, { message: 'Unexpected error.' }, 'close'], `${JSON.stringify(given)} ${method}`);
        assertGuarded(answer);
        assert.deepEqual(logger.entries.map((e) => e.level), ['error'], JSON.stringify(given));
      }
    }
    assert.deepEqual(server.rejected, []);
  });
  it('works with the real token check', async () => {
    const issuer = await startLocalIssuer({ mode: 'test' });
    try {
      const audience = 'https://rooms.example/';
      const tokenCheck = createTokenCheck({ mode: 'test', audience, trustedIssuers: [issuer.trustedIssuer] });
      const logger = memoryLogger();
      const surface = createAdminUiSurface(surfaceOptions({ logger }));
      await using server = await serve(async (req, res) => surface.handle(req, res, await callerOrRefusal(() => tokenCheck.authenticate(headersOf(req)), logger)));
      const token = (tenants: Record<string, string[]>, aud = audience) => issuer.issueToken({ audience: aud, userId: TENANTS[1], tenants, scopes: ['rooms:read', 'rooms:admin'] });
      const get = async (given: string) => call(server.port, 'GET', DESCRIPTION, given);
      const good = await get(await token({ [TENANTS[0]]: ['ADMIN'] }));
      assert.deepEqual(JSON.parse(good.body).operations.map((o: any) => o.name), ['room', 'site']);
      const several = await get(await token({ [TENANTS[0]]: ['ADMIN'], [TENANTS[1]]: [] }));
      assert.deepEqual([several.status, JSON.parse(several.body).tenants], [400, [...TENANTS]]);
      assert.equal((await get(await token({ [TENANTS[0]]: [] }, 'https://other.example/'))).status, 401);
    } finally {
      await issuer.close();
    }
  });
  it('describes each caller at the same time as another without mixing them up', async () => {
    const roles = service.roles.map((role) => role.name);
    const surface = createAdminUiSurface(surfaceOptions());
    await using server = await serve((req, res) => surface.handle(req, res, callerWith([tokenOf(req)])));
    const got = await Promise.all(roles.flatMap((role) => [role, role]).map(async (role) => [role, JSON.parse((await call(server.port, 'GET', DESCRIPTION, role)).body).operations.map((o: any) => o.name)] as const));
    for (const [role, names] of got) assert.deepEqual(names, service.operations.filter((o) => o.roles.includes(role)).map((o) => o.name));
  });
});

describe('answerAdminRefusal', () => {
  it('gives the status and the message of each refusal, and never the tenants', async () => {
    await using server = await serve(refusalHandler);
    for (const [token, status, message] of refusals) {
      for (const [method, path] of [['GET', DESCRIPTION], ['POST', '/other'], ['HEAD', DESCRIPTION]] as const) {
        const answer = await call(server.port, method, path, token);
        assert.deepEqual([answer.status, answer.headers['content-type'], answer.headers['www-authenticate'], answer.headers.connection], [status, 'application/json', status === 401 ? 'Bearer' : undefined, 'close'], `${token} ${method}`);
        if (method === 'HEAD') assert.equal(answer.body, '');
        else assert.deepEqual(JSON.parse(answer.body), { message }, `${token} ${method}`);
        assertGuarded(answer);
      }
    }
  });
  it('keeps the body of a 401 to 1 KiB', async () => {
    await using server = await serve(refusalHandler);
    const bodies = await Promise.all(['fits', 'over'].map(async (token) => (await call(server.port, 'GET', DESCRIPTION, token)).body));
    assert.deepEqual([bodies[0]!.length, JSON.parse(bodies[1]!).message], [1024, 'A valid bearer token is required.']);
  });
  it('rejects anything else with a TypeError, answering nothing', async () => {
    let given: unknown;
    const errors: unknown[] = [];
    await using server = await serve(async (req, res) => {
      await answerAdminRefusal(req, res, given as never).catch((error) => void errors.push(error));
      assert.equal(res.headersSent, false);
      res.writeHead(299).end();
    });
    const throwing = new Proxy({}, { get: () => { throw new Error('x'); } });
    const bad = [callerWith(['MEMBER']), new Promise(() => {}), throwing, undefined, null, 'internal', {}, { ok: false }, { ok: false, outcome: 'other', message: 'x' }, { ok: false, outcome: 'unauthenticated' }, { ok: false, outcome: 'tenantNotNamed', message: 'x' }, { ok: true, outcome: 'internal' }];
    for (given of bad) {
      errors.length = 0;
      const which = String(bad.indexOf(given as never));
      assert.equal((await call(server.port, 'GET', DESCRIPTION)).status, 299, which);
      assert.ok(errors.length === 1 && errors[0] instanceof TypeError, which);
    }
    assert.deepEqual(server.rejected, []);
  });
});

describe('a HEAD', () => {
  it('is answered as a GET without its body', async () => {
    await using server = await serve(surfaceHandler());
    for (const [path, token] of [[DESCRIPTION, 'member'], [DESCRIPTION, 'named'], [DESCRIPTION, 'none'], ['/admin/no.js', 'member']] as const) {
      const [get, head] = [await call(server.port, 'GET', path, token), await call(server.port, 'HEAD', path, token)];
      const { date: _, ...expected } = get.headers;
      const { date: __, ...got } = head.headers;
      assert.deepEqual([head.status, got, head.body], [get.status, expected, ''], `${path} ${token}`);
    }
  });
});

describe('a request’s body and connection, on HTTP/1.1', () => {
  const both = [['the surface', surfaceHandler], ['answerAdminRefusal', () => refusalHandler]] as const;
  it('is never waited for: the answer comes from the headers, and the connection closes', async () => {
    for (const [name, handler] of both) {
      await using server = await serve(handler());
      for (const body of ['Content-Length: 9', 'Transfer-Encoding: chunked']) {
        for (const [method, path, token, status] of [['POST', '/admin', 'member', 405], ['GET', DESCRIPTION, 'member', 200], ['GET', '/admin/x.js', 'member', 404], ['GET', DESCRIPTION, 'none', 401]] as const) {
          if (name === 'answerAdminRefusal' && token === 'member') continue;
          const { text, closed } = await raw(server.port, requestText(method, path, `Authorization: Bearer ${token}`, 'Expect: 100-continue', body));
          assert.ok(text.startsWith(`HTTP/1.1 ${status} `), `${name} ${text}`);
          assert.ok(!text.includes('100 Continue') && /\r\nconnection: close\r\n/i.test(text) && closed, `${name} ${text}`);
        }
      }
      assert.deepEqual([server.open.size, server.rejected], [0, []]);
    }
  });
  it('answers requests waiting on one connection in order, with no warning from Node', async () => {
    const warnings: Error[] = [];
    const warned = (warning: Error) => void warnings.push(warning);
    process.on('warning', warned);
    try {
      await using server = await serve(surfaceHandler());
      const { text } = await raw(server.port, ['/admin/a.js', DESCRIPTION, '/admin/b.js'].map((path) => requestText('GET', path, 'Authorization: Bearer member')).join('').repeat(3));
      assert.deepEqual(text.match(/HTTP\/1\.1 \d+/g), Array(3).fill(['HTTP/1.1 404', 'HTTP/1.1 200', 'HTTP/1.1 404']).flat());
      assert.deepEqual(warnings, []);
    } finally {
      process.off('warning', warned);
    }
  });
  it('closes the connection after a refusal, answering nothing behind it', async () => {
    for (const [name, handler] of both) {
      await using server = await serve(handler());
      const refused = await raw(server.port, requestText('GET', DESCRIPTION) + requestText('GET', DESCRIPTION, `Authorization: Bearer ${name === 'the surface' ? 'member' : 'none'}`));
      assert.deepEqual([refused.text.match(/HTTP\/1\.1 \d+/g), refused.closed], [['HTTP/1.1 401'], true], name);
      assert.deepEqual([server.open.size, server.rejected], [0, []], 'the one behind it is dealt with too');
    }
  });
  it('may be left by the client before it is answered', async () => {
    const surface = createAdminUiSurface(surfaceOptions());
    await assertSurvivesLeaving((req, res) => surface.handle(req, res, callerWith(['MEMBER'])), DESCRIPTION);
    await assertSurvivesLeaving((req, res) => answerAdminRefusal(req, res, answers['none'] as never), DESCRIPTION);
  });
});

describe('over HTTP/2', () => {
  it('answers alike, and ends only the stream of a request with a body or without a caller', async () => {
    for (const handler of [surfaceHandler(), refusalHandler]) {
      await using server = await serve(handler, 2);
      const session = await connected(server.port);
      const authorization = 'Bearer member';
      for (const method of ['GET', 'HEAD']) {
        // The client never ends these, so only the server can end the stream.
        const refused = await call2(session, { ':method': method, ':path': DESCRIPTION, expect: '100-continue' }, true);
        assert.deepEqual([refused.status, refused.headers['www-authenticate'], refused.continued, refused.body === ''], [401, 'Bearer', false, method === 'HEAD']);
        assertGuarded(refused);
        if (handler === refusalHandler) continue;
        for (const keepOpen of [false, true]) {
          const answer = await call2(session, { ':method': method, ':path': DESCRIPTION, authorization, ...(keepOpen ? { expect: '100-continue' } : {}) }, keepOpen);
          assert.deepEqual([answer.status, answer.continued, answer.rstCode, answer.body === '', answer.headers.connection], [200, false, 0, method === 'HEAD', undefined]);
          assertGuarded(answer);
        }
      }
      if (handler !== refusalHandler) {
        const posted = await call2(session, { ':method': 'POST', ':path': '/admin', authorization }, true);
        assert.deepEqual([posted.status, posted.headers.allow], [405, 'GET, HEAD']);
        assertGuarded(posted);
      }
      assert.equal(session.destroyed, false);
      assert.deepEqual([server.open.size, server.rejected], [0, []]);
      session.destroy();
    }
  });
});

describe('a failure of its own', () => {
  it('is a 500, logged once with the class of the error only', async () => {
    for (const version of [1, 2] as const) {
      const logger = memoryLogger();
      await using server = await serve(surfaceHandler({ logger }), version);
      let answer;
      if (version === 1) {
        answer = await call(server.port, 'GET', DESCRIPTION, 'broken');
        assert.equal(answer.headers.connection, 'close');
      } else {
        const session = await connected(server.port);
        answer = await call2(session, { ':path': DESCRIPTION, authorization: 'Bearer broken' }, true);
        session.destroy();
      }
      assert.deepEqual([answer.status, JSON.parse(answer.body)], [500, { message: 'Unexpected error.' }]);
      assertGuarded(answer);
      assert.deepEqual(logger.entries.map((e) => [e.level, e.details]), [['error', { error: 'RangeError' }]]);
      assert.ok(!JSON.stringify(logger.entries).includes('secret'));
      assert.deepEqual(server.rejected, []);
    }
  });
  it('never rejects, whatever the logger does', async () => {
    const throwing = { error: () => { throw new Error('x'); }, warn: () => { throw new Error('x'); } };
    await using server = await serve(surfaceHandler({ logger: throwing }));
    assert.equal((await call(server.port, 'GET', DESCRIPTION, 'broken')).status, 500);
    assert.deepEqual(server.rejected, []);
  });
});
