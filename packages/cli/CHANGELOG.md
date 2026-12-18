# @reaatech/agent-chaos-cli

## 0.2.0

### Minor Changes

- [#73](https://github.com/reaatech/agent-chaos/pull/73) [`fd1e137`](https://github.com/reaatech/agent-chaos/commit/fd1e1373f2e377e87ef43851740451808774f21b) Thanks [@reaatech](https://github.com/reaatech)! - Require Node.js 22.18 or later (Node 20 is end-of-life) and rebuild with the current toolchain. Dependencies refreshed: `minimatch` 11.0.12+ (GHSA-3924-r96c-gp9w), `ajv-formats` 3, `yaml` 2.9, `commander` 15.1. Packages are now published from CI with npm provenance.

### Patch Changes

- [#73](https://github.com/reaatech/agent-chaos/pull/73) [`fd1e137`](https://github.com/reaatech/agent-chaos/commit/fd1e1373f2e377e87ef43851740451808774f21b) Thanks [@reaatech](https://github.com/reaatech)! - Fix the published CLI: it crashed on startup because `package.json` was not exported, and `agent-chaos generate` failed because the scenario templates were not included in the `@reaatech/agent-chaos-scenarios` package. Templates now ship in `dist/templates` and a packed-tarball smoke test guards both.
- Updated dependencies [[`fd1e137`](https://github.com/reaatech/agent-chaos/commit/fd1e1373f2e377e87ef43851740451808774f21b), [`fd1e137`](https://github.com/reaatech/agent-chaos/commit/fd1e1373f2e377e87ef43851740451808774f21b)]:
  - @reaatech/agent-chaos-scenarios@0.2.0
  - @reaatech/agent-chaos-core@0.2.0
