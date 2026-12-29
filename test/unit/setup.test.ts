import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeService } from 'graphql-command-runner';
import { AdminUiSetupError, createAdminUiPage, createAdminUiSurface, signInProblems, type AdminUiPageOptions, type PageFiles } from '../../src/index.ts';
import { ENTITY_SPECS, FILES, ISSUER, SCHEMA, pageOptions, service, surfaceOptions } from '../support/service.ts';

const thrownBy = (make: () => unknown) => {
  try {
    make();
  } catch (error) {
    assert.ok(error instanceof AdminUiSetupError);
    assert.equal(error.name, 'AdminUiSetupError');
    assert.equal(error.message, error.problems.map((p) => p.message).join('\n'));
    return error.problems;
  }
  return [];
};
const named = (problems: readonly { check: string; object: string }[]) => problems.map((p) => `${p.check} ${p.object}`);
const problemsOf = (over: Partial<AdminUiPageOptions>) => named(thrownBy(() => createAdminUiPage(pageOptions(over))));

describe('the sign-in settings', () => {
  it('need an app in production only, and anything but the two exact modes is production', () => {
    for (const mode of [undefined, 'production', 'Development', 'test ', '']) {
      assert.deepEqual(named(signInProblems(pageOptions({ mode, signInApp: undefined }))), ['sign_in_app_missing signInApp']);
      assert.deepEqual(problemsOf({ mode, signInApp: undefined }), ['sign_in_app_missing signInApp']);
    }
    for (const mode of ['development', 'test']) {
      assert.deepEqual(signInProblems(pageOptions({ mode, signInApp: undefined })), []);
      assert.deepEqual(problemsOf({ mode, signInApp: undefined }), []);
    }
  });
  it('refuse an app in any mode that is not whole, in the words createAdminUiPage uses, repeating no value', () => {
    const signInApp = { issuer: 'https://example.eu.auth0.com', clientId: '' };
    for (const mode of [undefined, 'test']) {
      const problems = signInProblems(pageOptions({ mode, signInApp }));
      assert.deepEqual(named(problems), ['sign_in_app_invalid signInApp.issuer', 'sign_in_app_invalid signInApp.clientId']);
      assert.ok(!JSON.stringify(problems).includes('auth0'));
      assert.deepEqual(thrownBy(() => createAdminUiPage(pageOptions({ mode, signInApp }))), problems);
    }
  });
  it('refuse details over 2048 bytes as they are sent', () => {
    const settings = (clientId: string) => pageOptions({ signInApp: { issuer: ISSUER, clientId } });
    const { audience } = pageOptions();
    const bare = JSON.stringify({ app: { issuer: ISSUER, clientId: '', audience, scopes: ['rooms:read', 'rooms:write', 'rooms:admin', 'offline_access'] }, tokenByHand: false });
    const room = 2048 - Buffer.byteLength(bare);
    const two = 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2);
    for (const clientId of ['a'.repeat(room), two]) {
      assert.deepEqual(signInProblems(settings(clientId)), []);
      assert.deepEqual(problemsOf(settings(clientId)), []);
      const problems = signInProblems(settings(`${clientId}a`));
      assert.deepEqual(named(problems), ['sign_in_details_too_long signInApp']);
      assert.ok(!problems[0]!.message.includes('aaaa') && !problems[0]!.message.includes('éé'));
      assert.deepEqual(thrownBy(() => createAdminUiPage(settings(`${clientId}a`))), problems);
    }
  });
  it('never throw', () => {
    const app = { issuer: ISSUER, clientId: 'a' };
    for (const bad of [undefined, null, 3, {}, { signInApp: 3 }, { signInApp: app }, { signInApp: null, trustedIssuers: 'x' }]) assert.ok(signInProblems(bad as never).length > 0);
    for (const bad of [{ signInApp: app, trustedIssuers: [ISSUER] }, { signInApp: app, trustedIssuers: [ISSUER], scopes: null, audience: 1n }]) assert.doesNotThrow(() => signInProblems(bad as never));
  });
});

describe('the page files', () => {
  const file = { contentType: 'text/plain', body: '' };
  const withFile = (path: string, given: unknown = file) => problemsOf({ files: { ...FILES, [path]: given } as PageFiles });
  const sized = (bytes: number) => ({ contentType: 'text/plain', body: new Uint8Array(bytes) });
  const HALF = 2097152;
  it('may have the paths the contract allows', () => {
    for (const path of ['a.js', 'a/b/c-_D.0.map', 'a.b/c.d', '-.x', 'a.', 'x/sign-in.json']) assert.deepEqual(withFile(path), [], path);
  });
  it('may have no other', () => {
    for (const path of ['', '/a.js', 'a//b.js', 'a/', 'LICENSE', '.a.js', 'a/.b.js', '../a.js', 'a/../b.js', 'é.js', 'a b.js', 'a.js\n', 'a%2f.js', 'a\\b.js', 'sign-in.json', 'description.json']) {
      assert.deepEqual(withFile(path), [`page_file_invalid ${path}`], path);
    }
  });
  it('each need a content type, and there has to be a page', () => {
    for (const contentType of ['', 'text/é', 'a\r\nb: c', 'a\tb', undefined]) assert.deepEqual(withFile('a.js', { ...file, contentType }), ['page_file_invalid a.js']);
    assert.deepEqual(problemsOf({ files: {} }), ['page_file_invalid index.html']);
  });
  it('keep the page to 2048 bytes, counting text in UTF-8', () => {
    const page = (body: string | Uint8Array) => problemsOf({ files: { 'index.html': { contentType: 'text/html', body } } });
    for (const body of ['a'.repeat(2048), 'é'.repeat(1024), new Uint8Array(2048)]) assert.deepEqual(page(body), []);
    for (const body of ['a'.repeat(2049), `${'é'.repeat(1024)}a`, new Uint8Array(2049)]) assert.deepEqual(page(body), ['page_files_too_large index.html']);
  });
  it('keep all the files together to half of the limit', () => {
    const files = (...rest: PageFiles[string][]) => problemsOf({ files: { 'index.html': sized(1000), ...Object.fromEntries(rest.map((f, i) => [`${i}.bin`, f])) } });
    const text = (body: string) => ({ contentType: 'text/plain', body });
    assert.deepEqual(files(sized(HALF / 2), sized(HALF / 2 - 1000)), []);
    assert.deepEqual(files(sized(HALF / 2), sized(HALF / 2 - 999)), ['page_files_too_large files']);
    assert.deepEqual(files(text('é'.repeat((HALF - 1000) / 2))), []);
    assert.deepEqual(files(text(`${'é'.repeat((HALF - 1000) / 2)}a`)), ['page_files_too_large files']);
  });
  it('are reported with every other problem at once', () => {
    const problems = thrownBy(() => createAdminUiPage(pageOptions({ signInApp: undefined, files: { 'index.html': sized(HALF + 1), LICENSE: file } })));
    assert.deepEqual(named(problems).sort(), ['page_file_invalid LICENSE', 'page_files_too_large files', 'page_files_too_large index.html', 'sign_in_app_missing signInApp']);
    for (const problem of problems) assert.ok(problem.message.includes(problem.object), problem.message);
  });
});

describe('the arguments', () => {
  it('that cannot be described are every problem createAdminUiSurface throws, and no other', () => {
    const schema = `${SCHEMA.replace('  ping: String', '  loop(l: Loop): String @allow(roles: [GUEST])\n  again(l: Loop): String @allow(roles: [GUEST])\n  ping: String')}\ninput Loop { again: Loop }`;
    const looping = describeService({ name: 'rooms', schema, entitySpecs: ENTITY_SPECS });
    const given = { ...surfaceOptions({ service: looping }), files: {}, signInApp: undefined };
    assert.deepEqual(named(thrownBy(() => createAdminUiSurface(given))), ['arguments_not_describable loop', 'arguments_not_describable again']);
    assert.deepEqual(thrownBy(() => createAdminUiSurface({ service })), []);
  });
});
