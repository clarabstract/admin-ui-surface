# admin-ui-surface

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: vibecoded, code not reviewed by a person.** Written by Claude, an
> AI coding agent, from a contract a person approved. It has tests over real
> HTTP/1.1 and HTTP/2, but treat it as unaudited: it decides what a service
> tells whom about itself. Details in [AI-DECLARATION.md](AI-DECLARATION.md).

Serves the admin UI of one service, at `/admin`:

- the page's built files, which the host hands it, to anyone
- how to sign in, to anyone
- a description of the operations the caller may run, only to a caller
  with a valid token

It draws nothing, runs no operation and verifies no token itself. The full
contract, with every rule, is [spec/api.d.ts](spec/api.d.ts).

## Usage

```ts
import { adminDocuments, createAdminUiSurface, signInProblems } from 'admin-ui-surface';

// Before anything is opened. An empty list means the settings are fine.
const problems = signInProblems({ mode, signInApp, trustedIssuers });

// Register these with GraphQL, beside the service's own documents.
const registeredDocuments = { ...own, ...adminDocuments(service, own) };

const admin = createAdminUiSurface({
  service,    // the runner's description of the service
  tokenCheck, // the one token check every surface is given
  audience,   // what tokenCheck was made with
  files,      // { 'index.html': { contentType, body }, 'assets/main-CnU1f7Tg.js': … }; browsers keep what is in assets/ for a year
  signInApp,  // { issuer, clientId }, needed in production
  mode,       // 'development' or 'test'; anything else is production
  logger,     // { error, warn }; console by default
});

// For `request` and `checkContinue` events, for /admin and every path below it.
await admin.handle(req, res); // never rejects
```

`createAdminUiSurface` and `adminDocuments` throw an `AdminUiSetupError`,
whose `problems` list everything that is wrong.

## Where things are

| File | What it does |
| --- | --- |
| `src/create-admin-ui-surface.ts` | Routes, the token check, headers, failures |
| `src/describe-for-caller.ts` | Which operations, types and entities a caller is told of |
| `src/operations.ts` | Each operation as the page is told of it |
| `src/acts-on.ts` | Which record an operation acts on, and where its ID goes |
| `src/page-files.ts`, `src/sign-in.ts`, `src/documents.ts` | The other inputs, and their checks |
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
