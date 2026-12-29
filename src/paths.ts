/**
 * Where the admin UI is, on the service's own origin:
 *
 * - `page`: the page. This path, and every path that starts with it
 *   and a `/`, compared as sent, are the admin UI's.
 * - `signIn`: the `SignInDetails`, given to anyone.
 * - `description`: the `AdminDescription`, given only to a caller
 *   with a valid token.
 * - `signInReturn`: the one address the issuer sends a person back
 *   to, for signing in and after signing out. It gives the page.
 *
 * The host decides which requests need no token, and gives those to
 * `AdminUiPage` and all others to `AdminUiSurface`. Every path here
 * that needs a token has a `.` after its last `/`, so none can be
 * taken for an address inside the page. Frozen.
 *
 * @spec(partly: "framework-runtime:requirements.admin.generated-from-contract")
 * Drawing the page is graphql-admin-ui's. Switching it off, and
 * leaving it off where GraphQL is off, are the host's.
 */
export const ADMIN_UI_PATHS: {
  readonly page: '/admin';
  readonly signIn: '/admin/sign-in.json';
  readonly description: '/admin/description.json';
  readonly signInReturn: '/admin/';
} = Object.freeze({
  page: '/admin',
  signIn: '/admin/sign-in.json',
  description: '/admin/description.json',
  signInReturn: '/admin/',
});

/** What the path of every page file is below. */
export const FILES_PREFIX = '/admin/';

/** An address inside the page: `/admin`, or one below it whose last part has no `.`, so it is no file's. */
export const isPageAddress = (path: string): boolean => path === ADMIN_UI_PATHS.page || (path.startsWith(FILES_PREFIX) && !path.slice(path.lastIndexOf('/')).includes('.'));
