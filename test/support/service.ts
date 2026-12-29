import { readdirSync, readFileSync } from 'node:fs';
import { describeService, type ServiceDescription } from 'graphql-command-runner';
import type { Authenticated } from 'jwt-tenant-auth';
import type { AdminUiPageOptions, AdminUiSurfaceOptions, PageFiles } from '../../src/index.ts';

const fixtures = new URL('../fixtures/', import.meta.url);
export const SCHEMA = readFileSync(new URL('schema.graphql', fixtures), 'utf8');
export const ENTITY_SPECS = readdirSync(new URL('entities/', fixtures)).map((file) => readFileSync(new URL(`entities/${file}`, fixtures), 'utf8'));
export const service: ServiceDescription = describeService({ name: 'rooms', schema: SCHEMA, entitySpecs: ENTITY_SPECS });

export const ISSUER = 'https://example.eu.auth0.com/';
export const TENANTS = ['01jdq8m2k4t9v6x3c5b7n0p2r9', '01jdq8m2k4t9v6x3c5b7n0p2ra'] as const;

export function callerWith(roles: string[], scopes = ['rooms:read', 'rooms:write', 'rooms:admin']): Authenticated {
  return { ok: true, caller: { userId: '01jdq8m2k4t9v6x3c5b7n0p2rb', tenantId: TENANTS[0], roles, scopes }, tenants: TENANTS };
}

export const FILES: PageFiles = {
  'index.html': { contentType: 'text/html; charset=utf-8', body: '<!doctype html><p>pagé</p>' },
  'assets/main.js': { contentType: 'text/javascript; charset=utf-8', body: new TextEncoder().encode('1') },
};

export const pageOptions = (over: Partial<AdminUiPageOptions> = {}): AdminUiPageOptions => ({
  files: FILES,
  signInApp: { issuer: ISSUER, clientId: 'app-1' },
  trustedIssuers: [ISSUER, 'http://127.0.0.1:9/'],
  audience: 'https://rooms.example/',
  scopes: { read: 'rooms:read', write: 'rooms:write', admin: 'rooms:admin' },
  ...over,
});

export const surfaceOptions = (over: Partial<AdminUiSurfaceOptions> = {}): AdminUiSurfaceOptions => ({ service, ...over });
