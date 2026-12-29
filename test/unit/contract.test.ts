// The build against its contract, checked by the compiler, both ways.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type * as Spec from '../../spec/api.d.ts';
import * as built from '../../src/index.ts';

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Types<M extends { [k: string]: unknown }> = M;
const same = <_T extends true>() => {};
same<Same<typeof built, typeof Spec>>();
same<Same<built.AdminDescription, Spec.AdminDescription>>();
same<Same<built.SignInDetails, Spec.SignInDetails>>();
same<Same<built.SignInSettings, Spec.SignInSettings>>();
same<Same<built.AdminRefusal, Spec.AdminRefusal>>();
same<Same<built.AdminUiPageOptions, Spec.AdminUiPageOptions>>();
same<Same<built.AdminUiPage, Spec.AdminUiPage>>();
same<Same<built.AdminUiSurfaceOptions, Spec.AdminUiSurfaceOptions>>();
same<Same<built.AdminUiSurface, Spec.AdminUiSurface>>();
same<Same<built.HostDecision, Spec.HostDecision>>();
same<Same<built.AdminUiProblem, Spec.AdminUiProblem>>();
same<Same<built.AdminUiSetupError, Spec.AdminUiSetupError>>();

it('exports what the contract declares, and nothing else', () => {
  const names: Types<Record<keyof typeof Spec, true>> = {
    ADMIN_UI_PATHS: true,
    PAGE_FILE_LIMIT: true,
    AdminUiSetupError: true,
    answerAdminRefusal: true,
    createAdminUiPage: true,
    createAdminUiSurface: true,
    signInProblems: true,
  };
  assert.deepEqual(Object.keys(built).sort(), Object.keys(names).sort());
  assert.deepEqual(built.ADMIN_UI_PATHS, { page: '/admin', signIn: '/admin/sign-in.json', description: '/admin/description.json', signInReturn: '/admin/' });
  assert.deepEqual(built.PAGE_FILE_LIMIT, { bytes: 4194304, windowSeconds: 600 });
  assert.ok(Object.isFrozen(built.ADMIN_UI_PATHS) && Object.isFrozen(built.PAGE_FILE_LIMIT));
});
