# Command Center v1 Smoke Guide (T2 / S2)

Repeatable smoke runner for Command Center v1 built directly on existing `node --test` suites (no duplicate harness, no hardwired `/tmp` artifacts).

## Quick start

```bash
# Run all S2 smoke groups
bash tools/smoke-cc-v1.sh

# List groups and exact test files
bash tools/smoke-cc-v1.sh --list

# Run a single group
bash tools/smoke-cc-v1.sh animations
```

## Fixture isolation

`tools/smoke-cc-v1.sh` creates a fresh temporary directory via `mktemp -d` and exports:

- `HOME`
- `XDG_CONFIG_HOME`
- `XDG_DATA_HOME`
- `XDG_CACHE_HOME`

The directory is deleted on exit via `trap cleanup EXIT`. No real sessions, chats, or credentials are read or modified.

## S2 coverage matrix

| Group | Area | Test files | Classification |
|---|---|---|---|
| `ui` | Wide/narrow UI and terminal layout | `tests/command-center/view.test.ts`, `tests/command-center/panel.test.ts`, `tests/command-center/hidden-defects.test.ts` | Simulated (`node --test`) |
| `animations` | Animations and close/select arrow regression (S1) | `tests/command-center/live.test.ts`, `tests/command-center/curves.test.ts`, `tests/command-center/map-arrivals.test.ts`, `tests/command-center/close-activity.test.ts`, `tests/command-center/closing.test.ts` | Simulated (`node --test`) |
| `perms` | Permissions and image attachments | `tests/command-center/t41a-permissions.test.ts`, `tests/command-center/permission-words.test.ts`, `tests/command-center/images.test.ts`, `tests/command-center/new-session-images.test.ts`, `tests/attach/images.test.ts`, `tests/attach/stage-image.test.ts` | Simulated (`node --test`) |
| `diagram` | Diagram edit and export | `tests/diagram/editor.test.ts`, `tests/diagram/export.test.ts` | Simulated (`node --test`) |
| `remote` | Cross-machine synthetic transport | `tests/command-center/machines.test.ts`, `tests/remote/machines.test.ts`, `tests/remote/serve.test.ts` | Simulated (synthetic transport) |
| `voice` | Voice mocked and clipboard CLI plumbing | `tests/command-center/voice.test.ts`, `tests/command-center/voice-extension.test.ts`, `tests/attach/clipboard.test.ts` | Simulated (mocked CLI / plumbing) |

## Not covered by this smoke (tracked elsewhere)

| Check | Status | Where |
|---|---|---|
| Clean `npm install` + remote helper under `node_modules` | Separate task (high-risk item 5) | T3 / S3 |
| Two real machines over SSH/network | Pending real-environment verification | T4 / S4 |
| Actual microphone dictation and physical clipboard | Pending real-environment verification | T4 / S4 |
| Release media (images/GIFs from actual terminal) | Separate task | T5 / S5 |

## Negative control

Passing an unknown group name fails closed with exit code `2`:

```bash
bash tools/smoke-cc-v1.sh --bogus
```

## Notes

- Documentation-only changes (`docs/testing/cc-v1-smoke.md`) are passive docs and exempt from RED/GREEN.
- The runner requires Node `>=24` (matching `package.json` `engines.node`).
