# Changelog

## [0.2.0] - 2026-12-31

### Added

- Choose where a new session starts from the recipient menu or **+ New session** (`alt+n`): known folders on this machine, **Another folder…** with path completion, or another configured machine (text only, when the helper there is up to date).
- The `open_session` tool lets an interactive root session open another session in a named repository on request (needs Herdr).
- Notices while the Command Center is closed: one short notice in the chat in front when another session on this machine needs you or fails.
- Updated first screen with `What do you want to get done?`, the box with its place, and three starter ideas.

### Changed

- Drafts for new sessions keep both their folder and their machine so they never start in another destination unseen.
- Machines with an incompatible protocol version are retried every 5 minutes instead of every 30 seconds, and say which side to update.

### Fixed

- A message too large for another machine now says so and keeps your text and images.
- Kept and returned message lines for another machine now name that machine (including when a remote session start is uncertain).

## [0.1.1]

### Fixed

- A session with only an extension screen open (such as another Command Center, the diagram editor, or a menu) is no longer shown as needing you.
- When that session's Gentle Shell refuses a message while an extension screen is open, the status line says something is open there, keeps your text, and offers **Open session** (when running in Herdr), instead of asking you to answer a question that is not shown. With the current public Gentle Shell, the message is still refused until that screen is closed.

## [0.1.0]

First version.

### Added

- Command Center, opened with `/command-center`, `/cc` or `alt+c`: a live map of Pi sessions grouped by machine, with their state, tasks and subagents.
- Messages travelling between sessions on the map, with a short note for each message and a panel for notices sent to several sessions.
- Session panel with a chat summary (what it was last asked, its last steps, what it last said, and any failure) and a **Minimal view** toggle for cards with only name, project and state.
- One message box to send text, long text (via a private file), attached files and images, keeping unsent drafts across restarts.
- Answer open questions (including multi-part and multi-select forms when this package is installed in the asking session) and exact permission requests (**Allow once** / **Deny**) from the box.
- Start a new session (`alt+n`), close one with a 5-minute Undo window, and load or restart ended sessions from their saved files.
- Other machines on the map through the `src/remote/serve.ts` helper (configured in `pi-command-center.json`, typically over SSH).
- Voice dictation (`alt+t`), which needs Gentle Shell and its voice model; tested only with a simulated recorder.
- Two sources of live data, both published by gentle-pi: the desktop feed of `gentle-shell` sessions and the Gentle Tower hub, which also covers plain `pi`.
- Diagrams: the `tui_diagram` tool draws and updates them in the conversation; `/diagram [id]`, `alt+o` and `/diagram pin` (`alt+i`) open or pin them for keyboard or mouse editing, export and sending edits back to the agent.
