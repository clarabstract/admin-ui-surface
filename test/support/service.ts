import { readdirSync, readFileSync } from 'node:fs';
import { describeService, type ServiceDescription } from 'graphql-command-runner';
import type { Authenticated, AuthenticateResult, RequestHeaders, TokenCheck } from 'jwt-tenant-auth';
import type { AdminUiSurfaceOptions, PageFiles } from '../../src/index.ts';

const fixtures = new URL('../fixtures/', import.meta.url);
export const SCHEMA = readFileSync(new URL('schema.graphql', fixtures), 'utf8');
export const ENTITY_SPECS = readdirSync(new URL('entities/', fixtures)).map((file) => readFileSync(new URL(`entities/${file}`, fixtures), 'utf8'));
export const service: ServiceDescription = describeService({ name: 'rooms', schema: SCHEMA, entitySpecs: ENTITY_SPECS });

export const ISSUER = 'https://example.eu.auth0.com/';
export const TENANTS = ['01jdq8m2k4t9v6x3c5b7n0p2r9', '01jdq8m2k4t9v6x3c5b7n0p2ra'] as const;

export function callerWith(roles: string[], scopes = ['rooms:read', 'rooms:write']): Authenticated {
  return { ok: true, caller: { userId: '01jdq8m2k4t9v6x3c5b7n0p2rb', tenantId: TENANTS[0], roles, scopes }, tenants: TENANTS };
}

/** A stand-in for the token check: the token says what it gives. Counts its calls. */
export function fakeTokenCheck(answers: Record<string, AuthenticateResult> = {}): TokenCheck & { calls: number } {
  const authenticate = async function (this: { calls: number }, headers: RequestHeaders): Promise<AuthenticateResult> {
    check.calls++;
    const token = /^Bearer (\S+)$/.exec(headers.get('authorization') ?? '')?.[1] ?? '';
    if (token === 'throws') throw new Error('secret detail');
    return answers[token] ?? { ok: false, outcome: 'unauthenticated', message: 'No good token.' };
  };
  const check = { calls: 0, authenticate, authenticateInTenant: authenticate, trustedIssuers: [ISSUER, 'http://127.0.0.1:9/'] };
  return check;
}

export const FILES: PageFiles = {
  'index.html': { contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>pagé</p>' },
  'assets/main.js': { contentType: 'text/javascript; charset=utf-8', body: new TextEncoder().encode('1') },
};

export const options = (over: Partial<AdminUiSurfaceOptions> = {}): AdminUiSurfaceOptions => ({
  service,
  tokenCheck: fakeTokenCheck(),
  audience: 'https://rooms.example/',
  files: FILES,
  signInApp: { issuer: ISSUER, clientId: 'app-1' },
  ...over,
});
