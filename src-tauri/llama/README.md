# Bundled llama.cpp server (ADR-006)

This folder is shipped in the installer as a resource. Its binaries are not committed:
`pnpm fetch:llama` downloads the pinned official llama.cpp release, checks its SHA-256 and keeps
only `llama-server` (renamed `maintafox-ai-engine`, white label) and the libraries it loads. The
installer puts this folder in `ai-engine/`. Without them, the app works as usual and the
AI assistant shows that its engine is missing from this build.
