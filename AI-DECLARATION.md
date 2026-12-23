---
version: "0.1.2"
level: auto
processes:
  design: copilot
  implementation: auto
  testing: auto
  documentation: auto
---

This format is based on [AI-DECLARATION.md](https://ai-declaration.md/en/0.1.2).

## Notes

- Written by Claude, an AI coding agent, in one unattended session. A person approved the contract in `spec/api.d.ts`; the code, tests and documentation are Claude's. A second model reviewed the code. No person has.
- What checks exist: the compiler compares the build's types with the contract's. Unit tests cover the setup problems and the description (operations by role and scope, the record an operation acts on, types, entities, labels). Tests over real HTTP/1.1 and HTTP/2 cover every kind of answer and its headers, bodies that are never read, pipelined requests, failures and clients that leave. One test uses jwt-tenant-auth's real token check against its local issuer.
- What doesn't: no human code review, no security audit, no test in a browser or with the real page, no test through service-surfaces-host, and no test that graphql-surface runs the generated documents.
