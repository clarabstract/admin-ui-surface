# admin-ui-surface

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: vibecoded, code not reviewed by a person.** Written by Claude, an
> AI coding agent, from a contract a person approved. It has tests over real
> HTTP/1.1 and HTTP/2, but treat it as unaudited: it decides what a service
> tells whom about itself. Details in [AI-DECLARATION.md](AI-DECLARATION.md).

Serves the admin UI of one service, at `/admin`, in two parts:

- to anyone: the page's built files, which the host hands it, and how to
  sign in, within a fixed limit on how much of the files it sends
- to a caller the host has checked: a description of the operations that
  caller may run

It draws nothing, runs no operation and checks no token. The full contract,
with every rule, is [spec/api.d.ts](spec/api.d.ts).

## Usage

```ts
import { answerAdminRefusal, createAdminUiPage, createAdminUiSurface, signInProblems } from 'admin-ui-surface';

const signIn = {
  mode,           // 'development' or 'test'; anything else is production
  signInApp,      // { issuer, clientId }, needed in production
  trustedIssuers, // the token check's
  audience,       // what the token check was made with
  scopes,         // the service's read, write and admin scope, from the runner
};

// Before anything is opened. An empty list means the settings are fine.
const problems = signInProblems(signIn);

// What needs no token. Give it only GET and HEAD of the page's own paths.
const page = createAdminUiPage({
  ...signIn,
  files,  // { 'index.html': { contentType, body }, 'assets/main-CnU1f7Tg.js': … }; browsers keep what is in assets/ for a year
  logger, // { error, warn }; console by default
});
await page.handle(req, res); // never rejects

// Everything else under /admin, with what the host's token check found.
const admin = createAdminUiSurface({ service, logger });
await admin.handle(req, res, decision); // never rejects

// A refusal in the same form, for when the admin UI is off.
await answerAdminRefusal(req, res, refusal);
```

`createAdminUiPage` and `createAdminUiSurface` throw an `AdminUiSetupError`,
whose `problems` list everything that is wrong.

## Where things are

| File | What it does |
| --- | --- |
| `src/create-admin-ui-page.ts` | What is given without a token |
| `src/page-files.ts`, `src/page-file-limit.ts`, `src/sign-in.ts` | The page's files, how much of them is sent, and the sign-in details |
| `src/create-admin-ui-surface.ts`, `src/answer-admin-refusal.ts` | What needs a token, and every refusal |
| `src/answers.ts` | Headers, bodies, connections and failures of every answer |
| `src/describe-for-caller.ts` | Which operations, types and entities a caller is told of |
| `src/operations.ts` | Each operation as the page is told of it |
| `src/records-taken.ts` | Which record an operation acts on, and where the IDs of records go |
| `src/types.ts` | The contract's types |

## Tests

```
npm install
npm test
```

They need no database. The siblings are installed as copies
(`install-links=true`), so they share one `graphql`. After rebuilding one,
run `npm run refresh-siblings`; `npm test` refuses to run against stale
copies.
