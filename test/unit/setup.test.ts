import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeService } from 'graphql-command-runner';
import { AdminUiSetupError, adminDocuments, createAdminUiSurface, signInProblems, type AdminUiSurfaceOptions, type PageFiles } from '../../src/index.ts';
import { ENTITY_SPECS, FILES, ISSUER, SCHEMA, options, service } from '../support/service.ts';

const problemsOf = (over: Partial<AdminUiSurfaceOptions>) => {
  try {
    createAdminUiSurface(options(over));
  } catch (error) {
    assert.ok(error instanceof AdminUiSetupError);
    assert.equal(error.name, 'AdminUiSetupError');
    assert.equal(error.message, error.problems.map((p) => p.message).join('\n'));
    return error.problems.map((p) => `${p.check} ${p.object}`);
  }
  return [];
};

describe('the sign-in settings', () => {
  const trustedIssuers = [ISSUER];
  it('needs an app in production only, and anything but the two exact modes is production', () => {
    for (const mode of [undefined, 'production', 'Development', 'test ', '']) {
      assert.deepEqual(signInProblems({ mode, trustedIssuers }).map((p) => p.check), ['sign_in_app_missing']);
      assert.deepEqual(problemsOf({ mode, signInApp: undefined }), ['sign_in_app_missing signInApp']);
    }
    for (const mode of ['development', 'test']) {
      assert.deepEqual(signInProblems({ mode, trustedIssuers }), []);
      assert.deepEqual(problemsOf({ mode, signInApp: undefined }), []);
    }
  });
  it('refuses an app in any mode that is not whole, in the words createAdminUiSurface uses, repeating no value', () => {
    const signInApp = { issuer: 'https://example.eu.auth0.com', clientId: '' };
    for (const mode of [undefined, 'test']) {
      const problems = signInProblems({ mode, signInApp, trustedIssuers });
      assert.deepEqual(problems.map((p) => [p.check, p.object]), [['sign_in_app_invalid', 'signInApp.issuer'], ['sign_in_app_invalid', 'signInApp.clientId']]);
      assert.ok(!JSON.stringify(problems).includes('auth0'));
      assert.throws(() => createAdminUiSurface(options({ mode, signInApp })), { problems });
    }
  });
  it('never throws', () => {
    for (const bad of [undefined, null, {}, { signInApp: 3 }, { signInApp: { issuer: ISSUER, clientId: 'a' } }, { signInApp: null, trustedIssuers: 'x' }]) assert.ok(signInProblems(bad as never).length > 0);
  });
});

describe('the page files', () => {
  const file = { contentType: 'text/plain', body: '' };
  const withFile = (path: string, given: unknown = file) => problemsOf({ files: { ...FILES, [path]: given } as PageFiles });
  it('takes the paths the contract allows', () => {
    for (const path of ['a.js', 'a/b/c-_D.0.map', 'a.b/c.d', '-.x', 'a.', 'x/sign-in.json']) assert.deepEqual(withFile(path), [], path);
  });
  it('refuses any other', () => {
    for (const path of ['', '/a.js', 'a//b.js', 'a/', 'LICENSE', '.a.js', 'a/.b.js', '../a.js', 'a/../b.js', 'é.js', 'a b.js', 'a.js\n', 'a%2f.js', 'a\\b.js', 'sign-in.json', 'description.json']) {
      assert.deepEqual(withFile(path), [`page_file_invalid ${path}`], path);
    }
  });
  it('checks each content type, and that there is a page', () => {
    for (const contentType of ['', 'text/é', 'a\r\nb: c', undefined]) assert.deepEqual(withFile('a.js', { ...file, contentType }), ['page_file_invalid a.js']);
    assert.deepEqual(problemsOf({ files: {} }), ['page_file_invalid index.html']);
  });
});

describe('the arguments', () => {
  it('refuses an operation whose input type contains itself, and gives every problem at once', () => {
    const schema = `${SCHEMA.replace('  ping: String', '  loop(l: Loop): String @allow(roles: [GUEST])\n  ping: String')}\ninput Loop { again: Loop }`;
    const looping = describeService({ name: 'rooms', schema, entitySpecs: ENTITY_SPECS });
    assert.deepEqual(problemsOf({ service: looping, files: {}, signInApp: undefined }), ['sign_in_app_missing signInApp', 'page_file_invalid index.html', 'arguments_not_describable loop']);
  });
});

describe('the documents to register', () => {
  it('is every operation’s generated document under its own ID, frozen', () => {
    const documents = adminDocuments(service, { mine: 'query { ping }', 'Admin-ui:x': 'query { ping }' });
    assert.deepEqual(documents, Object.fromEntries(service.operations.map((o) => [`admin-ui:${o.name}`, o.responseDocument])));
    assert.ok(Object.isFrozen(documents));
  });
  it('refuses each document of the service’s own with a kept ID', () => {
    assert.throws(
      () => adminDocuments(service, { 'admin-ui:ping': '', ok: '', 'admin-ui:': '' }),
      (e: AdminUiSetupError) => e instanceof AdminUiSetupError && assert.deepEqual(e.problems.map((p) => [p.check, p.object]), [['document_id_reserved', 'admin-ui:ping'], ['document_id_reserved', 'admin-ui:']]) === undefined,
    );
  });
});
