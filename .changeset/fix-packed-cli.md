---
"@reaatech/agent-chaos-scenarios": patch
"@reaatech/agent-chaos-cli": patch
---

Fix the published CLI: it crashed on startup because `package.json` was not exported, and `agent-chaos generate` failed because the scenario templates were not included in the `@reaatech/agent-chaos-scenarios` package. Templates now ship in `dist/templates` and a packed-tarball smoke test guards both.
