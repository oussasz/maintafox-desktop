# ADR-006: Local AI engine as a bundled llama.cpp child process

**Date:** 2026-12-09
**Status:** Accepted
**Deciders:** Owner, AI Lead, coordinator

---

## Context

Maintafox will ship two optional maintenance assistants: Dalil for technicians and Marko for engineers.
They must run on the customer's PC with no internet during use, on a processor alone, and they must never
see data the signed-in person cannot see. The app must behave the same when no model is installed.

The models are open GGUF files of 1.3 to 3 GB. They are too large to ship in the installer and too heavy
to load inside the app process.

## Decision

We will run the language model in a **separate child process**: the official `llama-server` from llama.cpp
(MIT licence, pinned release `b13001`).

1. **Packaging.** The server binary and its libraries are bundled in the installer as resources
   (`src-tauri/llama/`). `scripts/fetch-llama.ts` fills that folder at build time from the official GitHub
   release and checks the archive's SHA-256. The app never downloads an executable at run time, which the
   Microsoft Store forbids.
2. **Model file.** The model is data. It is downloaded on demand in Settings › Assistant IA by a person
   with `ia.manage`, from the official Hugging Face repository. The app checks a SHA-256 pinned in the app
   (`src-tauri/src/ai/catalog.rs`) and keeps the file only if it matches. A file copied from a USB key goes
   through the same check.
3. **Process rules.**
   - It listens on `127.0.0.1` only, on a free port, with an API key drawn at random each start.
   - It runs at low priority, on 4 cores at most, with no console window.
   - It starts on first use and stops after 10 minutes idle, when the app closes, and when the model is
     removed.
   - Before a start, the app checks free memory against the model's need and refuses politely when it is
     too low.
4. **Trust boundary.** Only the Rust core talks to the server. The webview keeps its CSP and never reaches
   `127.0.0.1`. The core reads plant data with the person's own rights (the same `require_*` checks as the
   screens), builds a short fact sheet and sends only that. Personal, health, absence, audit, licence and
   credential data are never sent.
5. **Suggest only.** The assistants write nothing to the database. Every answer is a suggestion that a
   person reads.
6. **Permissions.** `ia.use` (ask the assistants) and `ia.manage` (install, remove and enable; step-up,
   administrators only by default).
7. **White label.** Customers see only our own names: "Maintafox IA Standard" (Qwen3.5 4B Q4_K_M) and
   "Maintafox IA Léger" (Qwen3.5 2B Q4_K_M). The status sent to the window carries our id, name and size,
   never the upstream name, file, URL or hash. The model is stored as `maintafox-ai-<id>.gguf`, the
   server is renamed `maintafox-ai-engine` and installed in `ai-engine/`, and the prompt forbids naming
   any AI model or vendor. Licences (MIT, Apache 2.0) are kept in `THIRD_PARTY_NOTICES.md`.
8. **Answers are CMMS cards, not free text.** The core first shows the plant's own records as cards: the
   attached work order or equipment, plus any record whose code is typed in the question (`CHD-01`,
   `OT-2026-0415`), each read with the person's rights; for equipment, its figures and its latest work
   orders. The model then writes only short typed lines, enforced by a grammar (GBNF): a summary, steps,
   findings (Marko), checks and safety reminders, each linked to the card it relies on.

## Rationale

- A crash or a memory spike in the model cannot take Maintafox down, and stopping the process gives all
  its memory back.
- llama.cpp is the reference GGUF runtime: CPU-first, MIT licence, an OpenAI-style HTTP API, and output
  constrained to a JSON schema (used for the topic check).
- Bundling the binary keeps the Store rule and lets us sign and pin exactly what runs.
- Downloading the model on demand keeps the installer small (about 25 MB more), and the app works the same
  with no model.

## Alternatives Considered

| Alternative | Reason Not Chosen |
|---|---|
| Link llama.cpp into the app (Rust bindings) | A model crash or out-of-memory would kill the app; needs a C++ toolchain on every build; memory not given back cleanly |
| Download `llama-server` at run time | Forbidden by Microsoft Store policy (dynamic code); one more thing to verify |
| Ollama or another local server installed by the customer | Extra install and service on the PC; we no longer control the version, the port or the security |
| Cloud model | Data would leave the site; needs internet; against the product promise |

## Consequences

**Positive outcomes:**
- The AI is optional and isolated. With no model installed, nothing changes for anyone.
- The same engine will later serve the OT structurer.

**Trade-offs and costs:**
- The installer grows by about 25 MB (Windows x64 CPU build).
- The build needs `pnpm fetch:llama` before `tauri build`.
- Small models make mistakes. The answers are labelled as suggestions and the topic check refuses
  non-maintenance questions.
- If the app is killed abruptly, the child process may survive until the next start. The next start
  stops any stale server it recorded.
