# gentle-shell-tui-cc

See every live [Pi](https://pi.dev) session on your machine from one terminal, answer their questions and send them messages. Let the agent draw architecture diagrams you can edit before it writes code.

It is one Pi package with two independent parts:

| Part | What it does | Needs |
|---|---|---|
| **Command Center** | Live map of your sessions, their tasks, subagents, questions and messages | [gentle-pi](https://github.com/Gentleman-Programming/gentle-shell), which publishes the session data |
| **Diagrams** | The agent draws a diagram in the conversation; you edit it and send the changes back | Only Pi |

```text
╭────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ ❯ New session in here: write its first message                                                                                 │
│ New session in here ⌄                                                                                                     Send │
╰────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
+ New session  1 needs you · 1 working · 1 idle
 3 sessions                                               [⌕ Find a session      ] ┆ 1 session needs you
│                                                                                  ┆ 1  Which header should the auth guide show?
╰╴╭─ This computer  Linux · 3 sessions ───────────────────────────────────────────╮┆    Docs · handbook
  │ ╭─ API refactor ────────────────────╮  ╭─ Docs ────────────────────── (1) ─╮  │┆
  │ │ api · ● working                   │  │ handbook · ■ needs you            │  │┆ Press its number to open one, or choose any
  │ │ ━━━━━━ ━━━━━━ ━━━━━━ ━━━━━━ ━━━━━ │  ╰───────────────────────────────────╯  │┆ other session in the map.
  │ │ Merge readers              2 of 5 │                                         │┆
  │ ╰───────────────────────────────────╯                                         │┆
  │                                                                               │┆
  │ ╭─ Web ─────────────────────────────╮                                         │┆
  │ │ web · ○ idle                      │                                         │┆
  │ ╰───────────────────────────────────╯                                         │┆
  │                                                                               │┆
  ╰───────────────────────────────────────────────────────────────────────────────╯┆
```

*Rendered by the package from example data, without colors.*

## Quick start

1. For the Command Center, have gentle-pi running in your sessions. Skip this if you only want diagrams.
2. Install this package (Node.js 24 or newer).

   ```bash
   # From npm
   pi install npm:gentle-shell-tui-cc

   # From a local checkout: loaded in place, not copied
   pi install /path/to/gentle-shell-tui-cc

   # From git
   pi install git:github.com/alesierraalta/gentle-shell-tui-cc
   ```

3. Start Pi, inside Herdr to start sessions from the box, and type `/cc`.

`gentle-shell` keeps its own home by default, separate from `pi`. To use the package there, run the same command with `gentle-shell install` instead of `pi install`.

## Open it

| How | Opens |
|---|---|
| `/cc` or `/command-center` | Command Center |
| `alt+c` | Command Center |
| Click on a diagram in the conversation (fullscreen mode) | That diagram |
| `alt+o` | The latest diagram |
| `/diagram` | The diagram of this conversation, or a list to choose from, newest first |
| `/diagram <id>` | That diagram |
| `/diagram pin` or `/diagram pin <id>` | Pins the latest diagram, or that one, above Pi's input; `/diagram unpin` takes it away |
| `alt+i` | Pins the latest diagram, or unpins the pinned one |
| `/diagram mode` | When the agent draws diagrams |

To go straight from your shell to the Command Center, add an alias:

```bash
alias pi-cc='gentle-shell "/cc"'   # or: pi "/cc"
```

This starts a normal session with the Command Center on top; closing it leaves you in that session. Avoid naming the alias `cc` if you use the C compiler of that name in the same shell.

## What works with `pi` and with `gentle-shell`

Both columns assume gentle-pi is loaded in the session you are **looking at**. gentle-pi publishes more about sessions started with `gentle-shell`.

| | Session started with `pi` | Session started with `gentle-shell` |
|---|---|---|
| **See it** | Yes: project, model, tasks, running subagents, recent conversation | Yes, plus branch, jobs and finished subagents |
| **Activity state** | `needs you`; else `working` or `idle` as its transcript ends, else when it was last active | `working`, `needs you`, `idle`, or `background work running` (`N subagents working`) |
| **Send a message** | Yes | Yes |
| **What you learn about the result** | Picked up (result unknown), or still queued | Accepted, rejected with the reason, or no answer in time |
| **See its question** | Only that one is waiting | The question, its options and the context the agent gave |
| **Answer its question** | Whole, with this package installed in that session | Whole, with this package installed in that session; else most single questions |
| **Messages between sessions** | Yes, if its transcript is found | Yes, if its transcript is found |

The `gentle-shell` column needs the Command Center to run in the **same Pi home** as that session. Opened from another home, it shows the session as in the `pi` column. So with the default separate homes, open it from `gentle-shell` to get the full view.

Diagrams work the same in both, with or without gentle-pi.

## Using the Command Center

The screen is one message box on top, one line under it, the map of sessions by machine, a panel, and at the bottom the last message between sessions. With no other sessions (only this idle, empty session itself, once not waiting for other machines), it shows `What do you want to get done?`, the box with its place, and three starter ideas (`Or start with one of these`) that fill the box without sending and can be chosen with the keyboard or mouse.

The line under the box counts the sessions in each state (need you, failed, working, finished, idle, not reachable), and those without permission prompts. Click the last message to write to the one who got it.

**Find a session.** The box at the right of the map's header: click it, or press `/` while the keyboard is on the map. It finds by name, project, machine, question, and a subagent's name or step. Enter chooses the first one found, Down goes to the map, Escape clears, and **Show all sessions** appears when nothing matches. Files that could not be read are listed in the help.

**One box.** It opens with nobody chosen and the keyboard in the box. Write and press Enter.

- **Nobody chosen:** the message starts a **new session** in the background, in the chosen place (the folder where you opened the Command Center by default, never in the session you are in). It needs Pi to run inside [Herdr](https://herdr.dev). Choose the place from the recipient menu (`alt+w` or click the recipient line under the box), or press **+ New session** (`alt+n`). Known places are the opened folder, the folders of this machine's open sessions, and the folders of this machine's Herdr workspaces (two with the same name show the shortest path tail that tells them apart, such as `api (client-a)`), followed by **Another folder…** to type or complete a local path, and any other configured machines (with a folder there). Starting on another machine sends text only (no files or images), and the package must be up to date there. Nothing is created until you send. The placeholder reads `New session in <place>: write its first message`, and once sent the line under the box says `Sent to a new session in <place>` with **Open session** (for sessions started on this machine; remote starts do not show **Open session** because the pane cannot be verified before it publishes its session); if the session comes up without showing your message, the box says so. It is an ordinary session: your text is all it is given, with nothing added to its prompt.

A session without a name is called by the first line of its first prompt (48 characters at most), else by its folder; for a session of another machine, by its folder. A Gentle Shell notice that wakes a session is nobody's prompt and never titles it.
- **A card chosen:** the message goes to that session. Choose it again, press Escape or **Close** to leave nobody chosen. What you wrote stays when you change who it is for.

**The panel** is always there: with nobody chosen it lists who needs you and which results wait. It keeps the question you are reading: another one never takes its place by itself. A pull request, issue or address in it opens with a click; a file of another machine is copied. For the chosen session it shows its question or its state, the buttons (**Open session**, profile, **Later**, **Close session**), what it was last asked, its last six steps (with their commands), up to twelve lines of what it last said, and its to-do. What it was last asked and did lately is missing for a session of a machine with an older version, which sends no summary. Then its subagents, each with what it does and its state (choose one to open its panel), and its resources. From 116 columns the panel stands to the right of the map; narrower, it comes above the map: with no question to read it scrolls on its own and the map keeps its rows, and under a question the two scroll as one column.

**Answering.** Click an option, or press its number and Enter, or write your own answer and press Enter. A question with several parts is asked one part at a time (leaving for another session and coming back keeps your progress), and a part that takes several choices ends with **Answer these** (click it, or press Enter again with nothing else written). If you both mark choices and type own words on a multi-select part that allows it, both are sent. Before sending a multi-part question, every part's answer is shown for review with **Change** links and **Send answers ⏎**. This works for sessions with this package installed, here or on another machine. A permission request that a session publishes with its exact action is answered with **Allow once** or **Deny**, and nothing else. Other extension dialogs, consents, tokens and `ask_user_choice` are answered only in their own terminal: the Command Center shows them without numbered options, and refuses them in the action path as well. `alt+o` or **Open session** takes you there.

**Nothing is sent** unless the screen showed it whole, and to whom. A message, question, or option that does not fit shows a cut indicator and can be scrolled (`pageUp`/`pageDown` or wheel); confirming waits until all of it has been drawn, over several frames, and an option also waits for all of its question. The review of a several-part question is sent only once all of it has been drawn, by scrolling if it does not fit. A review or a confirmation is not taken within a moment of appearing, and an answer that may have arrived is sent again only by a second press. A text kept from a new session that did not start is not sent from another folder until you say so. A message or new-session text that was never sent goes with the recipient you then choose. It never becomes an answer that way. Anything else (an answer, a text that came back or may have arrived, one kept by an older version, one for a new session in another folder) keeps what it was written for (machine, session or subagent, exact question and part) and goes elsewhere only after you take the new destination with its button. A message that may have arrived says so and is never sent again by itself.

**Files.** **Attach**, beside **Send**, asks for a path in the box (`Enter` attaches, `Esc` cancels); a terminal has no window to pick a file in. Pasting or dropping nothing but the paths of files does the same. A path you write inside a message is only text. Each file is a row above the text with its name, size and **Remove**. It is sent as its path, in an `Attached files:` block after the text, also with no text at all; the agent reads it. Files don't go to another machine yet, and an answer is only text.

**Images.** Paste or drop the path of a PNG, JPEG, GIF, WebP, BMP or TIFF file, or press `Ctrl+V` to take the image on this machine's clipboard. The text shows `[Image #N]` and a row above it gives the name and size, with **Remove**; deleting the whole token removes the image too (a partly deleted one stays as text). Up to 20 MB each and 32 MB together. They go to a session that says it takes images, on this machine or another (the helper there must be up to date). With images, a new session starts without the message, because its model is known only once it is up: text and images go as its first message when the session in the pane just started publishes that it takes images, and its agent refuses them if the model takes none. Keep the Command Center open meanwhile (the screen says they are not sent yet). If it closes first, or the session ends, does not show up within 60 seconds or can't take images, nothing is sent later by itself and your message and images are kept for you to send. An answer to a question is only text. Unsent images are kept with the text. There are no thumbnails and nothing is drawn while you drag a file, and the clipboard image can't be read over SSH (drop or paste a path to a file of the machine cc runs on). Reading the clipboard needs `wl-paste` or `xclip` on Linux (PowerShell under WSL).

**State.** A session started with `gentle-shell` publishes its own. For a `pi` session it is read from the end of the transcript and can be wrong, so it never enables an action or announces a session as finished.

**Colours** are Pi theme tokens: `warning` needs you, `accent` working, `success` finished, `error` failed or refused, `mdLink` messages between sessions, `border` what is chosen. Cards are filled; the boxes of the machines are not, so that a card stands out.

With a session chosen, the totals under the box stay; the hint about typing shows only where it fits beside them.

**Nothing you write is lost.** Text that hasn't been sent is still there after you close Pi, for the same session or new session (keeping both the folder and the machine it was written for); nothing is sent or started by itself. A draft written for one place or machine never starts in another unseen, and if a chosen folder is gone nothing starts elsewhere. The first message of a new session stays on screen, as starting, until that session shows it has it (a published turn or its saved file). If its tab goes first, the message comes back to you.

**Notices while closed.** When the Command Center is closed, another session on this machine that needs you or fails triggers one short notice in the chat in front (a session that finishes is shown only inside the Command Center). Inside Herdr, the chat in front is the focused pane of the focused tab; outside Herdr, it is the session where you last typed. Each event is claimed on disk so only one open Pi session per machine shows it, and events you already saw inside the Command Center are silent. Notices are for this machine only.

**The `open_session` tool.** Ask a session in plain words to open a new chat in another repository, with an optional first message (up to 4,000 characters, no null bytes). It needs Herdr. A repository name matches known folders (this machine's open or saved session folders) ignoring case, spaces, hyphens and underscores; an absolute or `~` path to an existing folder also works. If the name is unknown or matches more than one folder, nothing starts and the tool lists the candidates so the agent can ask you (it never falls back to the current folder). It runs only on your request, from an interactive root session (not subagents), at most 3 times per user turn, and a session opened this way cannot open other sessions until a person writes in it.

**Closing and loading.** In Herdr, a session's panel offers **Close session**. It asks first when that would cut something short (it works, its subagents do, it waits for your answer, or a message of yours waits for it), and when you started Pi in a shell that would close with it. The card goes at once and the pane is closed **5 minutes later**; until then **Undo** (or `alt+j`) brings it back. Closing the Command Center keeps the wait and Pi says when it closed. **Quitting Pi during the wait closes it then**, and says so; if Pi is killed instead, the session stays open. A reload or a session switch keeps the wait. A session that is sent a prompt with text, starts working or needs you during the wait is not closed: it stays open and you are told why; it also stays when that can't be checked. One closed while working may finish that work and is then closed. When the five minutes end, it also stays if a message is queued in it or it is compacting. That needs the new gentle-shell, which publishes both (and, on another machine, an up-to-date helper there); with an older one, a prompt still queued behind the running work doesn't stop the close, and a compaction still running then is cut off. In the session's own terminal, the Command Center does not see a `!` command, moving in `/tree` or text typed but not sent: none of them stops the close. A session on another machine is only closed while the Command Center is open; otherwise it stays.

A session of this computer that ended, or that you closed from here, and whose saved file is found, can be started again from that file (**Load session** or **Restart**), in a tab behind.

### Dictation

**Voice dictation**, under the box, or `alt+t`, starts a recording; the same stops and transcribes it. What is heard is written where the cursor was and is rewritten as it goes; what you type or edit meanwhile is kept. It needs Gentle Shell to do the recognition: without it, the button says dictation is not available. The voice model is installed with `/gentle:voice` in a chat; the Command Center never downloads it.

- **Whose microphone:** the one of the machine where the Command Center runs, named under the box for as long as it records. If you are connected by SSH, that is not the computer in front of you.
- **Privacy:** audio is recorded and transcribed on that machine and does not leave it; the Command Center only receives text. A dictated draft is stored as a typed one is (see [Privacy](#privacy)).
- **Testing status:** dictation was only tested with a simulated recorder, not yet with a real microphone.
- A recording also stops after 10 seconds of quiet, and at Gentle Shell's limit (2 minutes unless you changed it).
- Nothing is sent by itself: `Enter` while recording only stops. The text is sent once it has been on screen.
- The text is for whoever was chosen when the recording started. If you choose another, it says so and waits for you to take the new one by its button.
- `Escape` while recording drops what was heard and keeps what you typed. Closing the Command Center stops the recording and keeps its text; quitting Pi or reloading cancels it, keeping what was already in the box.

## Other machines

The map can show the sessions of your other machines, a box each, after **This computer** and in the order you list them. They are listed in `pi-command-center.json` in the agent dir (`~/.pi/agent`, or `GENTLE_PI_AGENT_HOME`). The same file can be copied to every machine: the entry that answers with this machine's hostname is left out.

```json
{
  "machines": [
    { "name": "laptop", "command": ["ssh", "-T", "-o", "BatchMode=yes", "laptop", "node", "gentle-shell-tui-cc/src/remote/serve.ts"] },
    { "name": "server-b", "command": ["ssh", "-T", "-o", "BatchMode=yes", "me@server-b", "node", "gentle-shell-tui-cc/src/remote/serve.ts"] }
  ]
}
```

Two optional keys say what an `ssh` run by a session means, so that the map can join the two machines:

```json
{
  "via": ["rtk", "my-ssh"],
  "machines": [
    { "name": "laptop", "hosts": ["192.0.2.20", "laptop.lan"], "command": ["ssh", "-T", "laptop", "node", "gentle-shell-tui-cc/src/remote/serve.ts"] }
  ]
}
```

- `hosts` (per machine): other names or addresses an `ssh` may write for it.
- `via`: other commands that work like `ssh`.

`command` is a list of arguments, run without a shell locally (so `~` is not expanded there; after `ssh`, the remote shell expands it). It must run `src/remote/serve.ts` from a checkout (with a Node that runs TypeScript), or `dist/remote/serve.js` from an npm install: `~/.pi/agent/npm/node_modules/gentle-shell-tui-cc/dist/remote/serve.js` for `pi install npm:gentle-shell-tui-cc` (under the project's `.pi/npm/` with `-l`, or in your changed Pi agent folder), or `node_modules/gentle-shell-tui-cc/dist/remote/serve.js` for a project's own npm install. It must not ask for a password. Name each machine as its intercom names it, so that messages between machines can be joined. No file means this machine only, as before; what is wrong with the file is said on screen. One process per machine runs only while the Command Center is open, and it opens without waiting for any of them. The footer count looks at this machine only.

**What works on another machine:** seeing its sessions, answering a question, writing a message with its images, closing a session, and starting a new session with text only (the helper there needs one running Herdr server and `gentle-shell` or `pi` on `PATH`, `~/.local/bin` or `~/.npm-global/bin`), with the same rules as here. Changing a profile or the permission mode does not.

**A machine that does not answer** says so on its box (`not reachable`, `connecting…`; the help says which one has an incompatible version, which side to update, and retries incompatible versions every 5 minutes). Its last known sessions stay in one dimmed `not reachable` line, do not count, and take nothing. A message too large for a machine says so and keeps your text and images. When an action was on its way as the machine dropped, the screen says it may still run; nothing is sent again by itself.

**Messages between sessions.** With no session chosen the map has no lines. A new message travels from who wrote it to who got it, one light at a time on each line, four on the map. With a session chosen, a curve grows to each one it wrote to or heard from in its last exchange, its head on who got the last one. An exchange begins with what you wrote to it, or with a message of another session that answers nothing. With nobody chosen, the last six pairs that wrote to each other keep their cards. Where no curve can tell it (one column of cards, or the other end is not on the map), the card says `→ Name: text` or `← Name: text`. A message to or from another machine reaches its exact session once that session has been written to from another machine; else its machine's box. What goes back to the last message of another session is a reply, in its own colour. Between sessions a light leaves a thin trail for a moment.

What each message says is a note for six seconds, or as long as the mouse is on it; clicking it opens the session. It goes under the panel's list while the panel is beside the map with no session chosen, and over the card of who got it otherwise.

**Notices.** What a session wrote to several others since your last message to it is in its panel, under its subagents: who got it, what each answered, what could not be sent, and which open sessions got nothing. Its card says so in one line; choosing it sees it, and the line stays until you choose something else. On the map it is one note, "To N sessions".

**Minimal view.** The button at the end of the map's header (click it, or Tab from the Find a session box) leaves each card its name, project and state: no tasks, subagents, message or notice lines. It is off until you press it, and kept as `commandCenterMinimal` in `pi-command-center.json`.

## Command Center keys

In the screen, `alt+h` shows this list. Arrows, page keys, Enter, Tab and Escape follow your Pi keybindings; these are the defaults.

| Key | Action |
|---|---|
| letters | Write in the box |
| `enter` | Send what is written; on the map, choose the card, and again to leave nobody chosen |
| `shift+enter` | New line |
| `tab` | Give the keyboard to the map, then to the panel's buttons, options and rows, and back; `space` presses one, and chooses the card the keyboard is on |
| arrows | With nothing written, or on the map: move on the map |
| `pageUp` `pageDown` `home` `end` | A page of the map or the panel; its first and last |
| `1`-`9` | With nothing written: open that session that needs you; in its question, outside the box, go to that option |
| `escape` | Back one step: view, search, chosen session; then close |
| `/` | With the keyboard on the map: the Find a session box |
| `-` | On a card of the map: hide or show its subagents |
| `alt+c` | Close |
| `alt+n` | New session |
| `alt+t` | Dictate; again, stop and transcribe |
| `alt+w` | Choose who you are writing to |
| `alt+o` | Open the chosen session |
| `alt+m` | Its profile |
| `alt+r` / `alt+j` | Later / undo the last "later" |
| `alt+e` | The next session that needs you |
| `alt+i` | Put back a text that did not go |
| `alt+=` / `alt+-` | Show all of the panel / hide or show subagents |
| `alt+h` | Help |

### Command Center mouse

In Pi's fullscreen mode, everything with a name on screen takes a click: a card to choose it, an option to answer, the buttons, **+ New session**, the recipient under the box, **/ Find a session**. A click in the text places the cursor.

## Differences from Gentle GUI

The Command Center follows Gentle GUI (Gentle Shell GPUI). Where it differs:

**Because it runs in a terminal**

- **Attach** asks for a path; there is no window to pick a file.
- No thumbnails, and nothing is drawn while you drag a file.
- Curves are thin and grow in about two steps.
- There is no reduced-motion setting for the Command Center.
- A session's agents cannot be opened from here.
- The Command Center opens inside a Pi session, and that session is on the map too: it has a card and can be written to from here. Gentle GUI's Command Center is a screen of the app, outside every session.
- A line for an `ssh` to another machine ends at that machine's box, not at one of its sessions.
- No sessions are listed as not loaded, and there is no **Load all**: Herdr restarts the agents of its restored panes itself (`resume_agents_on_restore`, with its official integrations).
- Dictation needs Gentle Shell and uses the microphone of the machine where the Command Center runs, named while it records; Gentle GUI borrows the voice of a session on its own computer.
- Its key is `alt+t` (Gentle GUI: `ctrl+shift+space`, which most terminals don't send), and there is no sound level drawn.
- `Enter` while recording only stops; Gentle GUI stops and sends. What was not shown is never sent.
- A recording's text stays for whoever was chosen when it started; Gentle GUI sends to whoever is chosen when you send.
- The voice model is installed with `/gentle:voice` in a chat, not from the Command Center.

**On purpose**

- The panel sums up the chosen session's chat: what it was last asked, what it did lately and what it last said.
- `Escape` goes back a step, and then leaves.
- Safety holds: nothing is sent, closed or approved without being seen; a permission is only **Allow once** or **Deny**.
- A closed session can be brought back for five minutes (**Undo**).
- The `open_session` tool lets a session open another one in a named repository on request; neither Gentle GUI nor Gentle Shell gives agents this.
- The first screen has no rose animation and does not show the default model.
- Starting a new session on another machine sends text only (no files or images), and the package must be updated there.
- Notices while the Command Center is closed are only for this machine.
- A Gentle Shell wake notice never titles a session.

## Diagrams

Ask the agent to draw a system, or let it propose one: its instructions tell it to diagram systems with four or more interacting parts before implementing them. It uses the `tui_diagram` tool, and the result appears in the conversation:

```text
┌─────────────────────┐
│ Web app             ├────╮
│ client              │    │
└─────────────────────┘    │
                           │
                           │        ╭─ Backend ─────────────────────────────────────────────────────╮
                           │        │                                                               │
                           │        │                                       ┌─────────────────────┐ │
                           │        │                            ╭╌Emails╌╌▶│ » Jobs              │ │
                           │        │ ┌─────────────────────┐    ╎          │ queue               │ │
                           ╰─Orders─┼▶│ API                 ├╌╌╌╌╯          └─────────────────────┘ │
                                    │ │ service · Rust      ├━━━╮                                   │
                                    │ └─────────────────────┘   ┃           ┌─────────────────────┐ │
                                    │                           ╰━━Writes━━▶│ ≡ Orders DB         │ │
                                    │                                       │ database · Postgres │ │
                                    │                                       └─────────────────────┘ │
                                    │                                                               │
                                    ╰───────────────────────────────────────────────────────────────╯
```

Open it with a click, `alt+o` or `/diagram`, change it, and press `s`. The agent receives your list of changes and the new state as a message. Nothing is sent before you press `s`.

Closing with unsent edits keeps them (and your note) until you leave the Pi session: reopening the diagram shows them, still unsent. If the agent updates the diagram, your edits are replayed on the new version, both while it is open (after any prompt, list or drag in progress) and when you reopen it; edits that no longer fit are listed.

When the agent updates a diagram you have open, what it added or changed is marked with `✱` until your next key or click, and the status line names what it removed. In the conversation a diagram reads `Drawing…` while the agent is still sending it, and `closed by the agent` once it closes it.

### The card in the conversation

The card shows the whole diagram at the width it has: as drawn by the agent, turned (left to right or top to bottom), or with smaller boxes and full names. When the labels do not fit on the edges, the boxes are laid out on a grid, each edge carries a number and a list under the drawing says what each one is. When no drawing fits in 40 rows (more than 16 nodes, a very dense diagram or a very narrow terminal), it is a text outline: the groups, their nodes and who sends what to whom. Positions you gave nodes count in the card only while they keep it whole. Its last line says how to open it.

In fullscreen mode a click opens the diagram, and a card that a later version replaced becomes one line with what that version changed. Regular mode leaves the mouse to the terminal and cannot redraw what has scrolled away: drawn cards stay as they are, and each update is one line. `ctrl+o` draws such a line whole.

### Export

Press `E` (or click `[export]`) for the menu. It exports the diagram as you see it, unsent edits included.

| Entry | What it does |
|---|---|
| Copy to clipboard: Mermaid, text, JSON | Copies through Pi. Over SSH this relies on your terminal supporting OSC 52 |
| Save to file: Mermaid, text, JSON | Shows the exact path first, in `docs/` when the project has one. `enter` writes it, `e` changes the path, `escape` cancels. An existing file is replaced only after `y` |
| Ask agent to add to docs | Closes the diagram and leaves the request, with the Mermaid, in Pi's input. Nothing is sent until you send it |

Saving stays inside the folder Pi runs in: a path that leaves it, or goes through a symlink, is refused. It does not create folders. There is no SVG or PNG export.

### Minimap

The diagram opens in the middle of the screen, and panning (wheel, drag the background, or shift+arrows) goes past its edges until the outer boxes reach the middle; `f` centers it again. Boxes always show their whole title and description; `-` switches to the compact view, which shows titles only. `[auto layout]` on top (or `R`) puts every box back where the automatic layout places it, as one edit that `u` undoes; boxes the agent had placed are moved there, since an edit cannot remove a position.

When the diagram does not fit the screen, a small map shows in a corner clear of the selected box: `■` is the selection, `▪` the other boxes and `░` what you are looking at. Click or drag it to move the view. `v` (or `[map]`) hides and shows it. It does not show on screens under 48 columns or 17 rows.

### Pinned above the input

`/diagram pin`, `alt+i`, or `P` in the editor keeps one diagram in view while you talk: a read-only view of up to eight rows above Pi's input, at compact detail. It follows the agent's updates and the edits you send (not the ones still unsent). When it does not fit, it shows the part around what changed last, marked with `✱`; on a very narrow terminal, only the counts. It never takes the focus. Pinning another diagram replaces it. The pin is stored in the Pi session, and goes when the diagram is closed; it is hidden while diagrams are off.

### Motion and grid

In the editor, the dashes of async and data connections march toward their target, four frames a second, only while one is on screen. For still dashes, set `"diagramMotion": false` in Pi's `settings.json`. The editor also draws faint dots on empty cells, wider apart at compact detail. Exports, copies, the diagram in the conversation and the pinned view have neither.

### When the agent draws

`/diagram mode` offers three choices, or name one: `/diagram mode off`.

| Mode | Behaviour |
|---|---|
| `proactive` (default) | The agent also draws unasked, when a diagram helps |
| `on-request` | Only when you ask, or to update an open diagram |
| `off` | The `tui_diagram` tool is removed from what the agent sees. Diagrams already drawn can still be opened |

The choice is stored in the Pi session. To start every session in one mode, set `"diagramUiMode": "off"` (or `"on-request"`) in Pi's `settings.json`.

### What a box shows

| Mark | Meaning |
|---|---|
| `≡` `»` `ƒ` `¶` before the label | Database, queue, function, note; the other kinds have no glyph. An `icon` the agent sets picks one of these four when it names the same thing, else the kind's stays |
| `+` `√` `×` `!` at the right | Status: planned (its border is also dashed), existing, deprecated, risk |
| `<>` at the right | The node points at code |

At full detail a box shows up to two lines of its description, above its kind, status and tech.

### Ask about this

Press `A` (or click `[ask]` under the diagram, or a box's `<>`) to close the diagram and leave a reference to the selection in Pi's input, for you to finish your question: `About “API” (api) in the “Checkout” diagram (checkout): `. A node with a code reference adds `code src/api.ts:42,`. Nothing is sent, unsent edits are kept, and the text is added after whatever you had typed. If that is a `!` command, nothing is added.

### Diagram keys

| Key | Action |
|---|---|
| arrows | Select the nearest node |
| `tab` / `shift`+`tab` | Select the next or previous connection of that node; `escape` clears it |
| `space` | Add the node to a multiple selection, or take it out |
| `e` or `enter` | Rename the node, or edit the connection's label (an empty one removes it) |
| `k` | Choose the node's kind, or the connection's style |
| `p` | Choose the node's status |
| `t` / `i` | Edit the tech / the description |
| `a` | Add a node |
| `d` or `delete` | Delete; on a group, ungroup it (its nodes stay) |
| `g` | Group the selection |
| `ctrl`+`a` or `*` | Select every node |
| `A` | Ask about the selection |
| `M` | Put the node in another group, in none, or in a new one |
| `G` | Select a group, then the next; `e` renames, `i` describes, `d` ungroups, `m` moves its nodes |
| `c` / `C` / `x` | Connect to / connect from (the new connection is selected, so `e` labels it) / disconnect another node |
| `m` | Move with the arrows; `enter` keeps, `escape` reverts |
| `o` | Switch between left-to-right and top-to-bottom |
| `u` / `r` | Undo / redo |
| `D` | Discard every edit (`u` brings them back) |
| `n` | Write a note that goes with your edits |
| `s` | Send the edits and the note to the agent |
| `shift`+arrows or `H` `J` `K` `L` | Pan |
| `+` / `-` | More / less detail |
| `f` | Fit to the screen |
| `E` | Export: copy, save to a file, or ask the agent to add it to the docs |
| `v` | Hide or show the minimap |
| `l` | Lock or unlock editing |
| `P` | Pin above Pi's input, or unpin |
| `?` | Help |
| `q` or `escape` | Close; unsent edits are kept |

Lists opened by `k`, `p`, `M` and `E` take `up`/`down`, `enter` and `escape`, or a click. A selected node has a double border; a selected connection is drawn with double lines and a hollow arrowhead, and its ends, style and label show under the diagram. Deleting a connection leaves nothing selected until you press an arrow or click.

Node borders, group frames and connections take their colors from your Pi theme: a node from its `color`, else from its kind; a group and a connection from their `color`, else from their default (a connection's follows its style).

### Mouse

The mouse works in diagrams only, and only in Pi's **fullscreen mode** (`tuiMode: "fullscreen"`, Pi's default). In regular mode, use the keys.

| Gesture | Action |
|---|---|
| Drag a box | Move it; dropped in another group's frame it joins it, dropped outside its own it leaves (a group's only node stays) |
| Click a group title | Select the group |
| Double-click a group title | Rename it |
| Drag a group title | Move its nodes; they stay in the group |
| Double-click a box | Rename it |
| Click a line or its label | Select the connection |
| Double-click a line or its label | Edit its label |
| Point at a line | Highlight it (not inside tmux, screen or Zellij) |
| Drag a box's `●` (bottom right) to another | Connect them |
| Drag a box's `○` (top left) to another | Connect the other into it. Both handles show on the selected and the pointed box, not when locked |
| Click `<>` on a box, or `[ask]` | Ask about it |
| `shift`-drag or `alt`-drag | Select several |
| `shift`-click or `alt`-click a box | Add it to the selection, or take it out |
| Drag the background, or wheel | Pan (`shift`-wheel pans sideways) |
| `ctrl`-wheel | More or less detail |
| Click a line of an open list | Choose it; a click elsewhere closes the list |
| Click or drag the minimap | Move the view there |
| `[export]`, `[map]` (top line) | Export menu; hide or show the minimap |
| `[write]`, `[overwrite]`, `[change path]`, `[cancel]` | Answer the save confirmation |

Many terminals keep `shift`-drag for selecting text; use `alt`-drag there.

### The `tui_diagram` tool

You do not call it yourself; the agent does.

| Action | What the agent passes |
|---|---|
| `show` | A `spec` with nodes, edges and groups, plus an optional `id` and `title` |
| `update` | The `id` and a `patch` to merge, or a `spec` to replace the whole diagram |
| `close` | The `id`; the diagram is removed. Refused while you have it open or hold unsent edits to it |

Diagrams are stored in the Pi session, so they come back when you resume it.

## Privacy

When you configure other machines, Command Center uses SSH to exchange session data, including question previews and answers. It also reads and writes local files:

| Location | Use |
|---|---|
| `<Pi home>/desktop/sessions` | Reads what `gentle-shell` sessions publish |
| `<Pi home>/desktop/inbox` and `outbox` | Checks that a session is listening, writes your actions, and reads then deletes their results |
| `<Pi home>/desktop/pi-command-center-drafts` | Stores what you wrote and haven't sent, with its images, **unencrypted**, in your user's agent folder, readable by your user |
| `<Pi home>/desktop/pi-command-center-away` | Tracks the session where you last typed and claimed away notices on this machine |
| The temporary folder, `pi-command-center-messages-<uid>` | Private copies of long messages and of images being sent; those over a day old are removed when a new one is made |
| `<Pi home>/pi-command-center.json` | Read for your machines; written when you press **Minimal view** |
| `<Pi home>/desktop/pi-command-center-answers` | In an interactive session: stores the open question, options and previews on disk and receives the answer |
| `~/.gentle-shell/tower/sessions` | Reads what every gentle-pi session publishes, including its recent conversation |
| `~/.gentle-shell/tower/inbox` | Writes your actions for sessions without a desktop inbox |
| Pi's session transcripts, of live sessions only | Finds messages between sessions and between a session and its subagents |
| A file in the folder Pi runs in | Written only when you save a diagram export and confirm the path shown |
| Your clipboard | Written only when you choose a copy entry of the diagram export |

`<Pi home>` is `~/.pi/agent` for `pi` and `~/.gentle-shell/agent` for `gentle-shell` by default. `GENTLE_PI_AGENT_HOME`, `PI_CODING_AGENT_DIR` and `GENTLE_TOWER_HOME` change these locations.

**Who can answer for you.** The new answer folder is under `desktop`. Gentle-pi blocks literal paths there in its file and shell tools, but other processes running as your user can still write answers. The model receives these answers and may act on them. They do not count as human authorization in auto permission mode or reset its denial counters, even when you sent them yourself. This does not change gentle-pi's own inbox.

**Linked-machine messages and permission modes.** When permission prompts are off in a session (`yolo` or `super-yolo`), messages arriving from linked machines are untrusted text that can steer a model that acts without asking. The Command Center counts those sessions as `without prompts`, shows a warning inside their panel, and forwards gentle-shell's notice once per session instead of hiding it. Turning intercom off manually (`/gentle:intercom off`) lasts only until Pi restarts (it stays off across `/reload` in the same process).

The new channel checks the relevant gentle-pi files against audited versions (5.4.0 and 5.6.1). If it cannot verify them or mark an answer as remote, use the original terminal. Consents, permission requests, token prompts and `ask_user_choice` never use this channel.

**Transcripts hold your private conversations.** The package reads the end of each file, parses only the lines that mention gentle-pi's records or a subagent tool, and keeps in memory only:

- the messages other sessions sent to that one (up to 2,000 characters each), and what it sent to others;
- the last thing it was asked (up to 1,000 characters), its last six steps (a line of up to 160 characters each, commands included) and why its last turn failed;
- the machine an `ssh` it ran went to, when that is one you configured;
- of subagent traffic, the first 160 characters of each task, reply and message the session sent to a subagent, and of each question, message, result or failure a subagent sent back, with the subagent's agent name, its task id and the time.

Everything else is discarded and never shown or stored. Separately, the first prompt of an unnamed session of this machine titles it. A machine you configure sends what was read on it to the Command Center that asks. Nothing read from a transcript is written to disk.

**What you send does go further.** A message, an answer or a diagram edit becomes input to that session's agent, which passes it to its model provider like anything you type there.

## Known limits

**Sessions**

- Only sessions with gentle-pi loaded, here and on the machines you list. A plain `pi` session started with `GENTLE_TOWER=off` does not appear.
- It needs a terminal of at least 40 columns by 12 rows.
- It depends on file formats owned by gentle-pi, which can change. This version was built against gentle-pi 5.6.1 and Pi 1.12.0.

**Questions and messages**

- Without this package in the asking session, forms with several parts and multiple-choice questions are answered in its own terminal. So is a permission request, unless the session publishes it with its exact action, for **Allow once** or **Deny**.
- A message over 4,000 characters goes as a private file the session is told to read, up to 1 MiB; typed answers are up to 2,000 characters.
- A `gentle-shell` session refuses messages while it has an open question. With the current public Gentle Shell, it also refuses messages while only an extension screen (such as another Command Center, the diagram editor, or a menu) is open there, until that screen is closed. It also refuses commands such as `/model` and `!` shell commands.
- After 15 seconds without an answer, an action still unread by a `gentle-shell` session is taken back. If it was already read, it may still run, and the Command Center says so. For a plain `pi` session it stays queued.

**Messages between sessions**

- Some may be missing. It shows those received by live sessions, looking at the last 1 MiB of each transcript and keeping the latest 50, plus the latest 50 of each one's subagent traffic.
- A task or reply sent from inside a `codemode` script is not recorded as a call of its own, so it is not shown. The sender's own record of a message between sessions is missed the same way; the recipient's still shows.
- An end of a message between machines is joined to a session only when both machines recorded it, or when the machine the record names is called the same in your list. Otherwise it is named as told.
- A line between two sessions is drawn only where there is blank room for it. A light is not drawn where there is none; the note still shows.
- From an npm install, run `dist/remote/serve.js` (Node does not strip TypeScript under `node_modules`): see **Other machines** for the path; from a checkout, `src/remote/serve.ts` still works directly.
- After a machine reconnects, a question left for later may be back in its place.
- Transcripts are looked up in the Pi home you opened it from, so sessions of another home show none.

**Diagrams**

- Nodes and edges only: no sequence, state or entity-relationship diagrams.
- The lists for kind, status, style and group open from the keyboard only, and you cannot change a `color`: ask the agent to.
- The `[export]` and `[map]` buttons are cut off on narrow screens; `E` and `v` still work.
- Copying cannot confirm that a terminal accepted the text. Very large drawings cannot be exported as text: use Mermaid or JSON.
- A diagram saved as a template, SVG and PNG are not offered.
- A group with no nodes is not drawn; `M` still lists it. A frame too narrow for its title can only be selected with `G`.
- Unsent edits are kept in memory only: quitting Pi, `/reload` or switching sessions loses them.
- Where connections share a stretch of line, a click picks the one drawn on top; `tab` reaches each of them. Dragging from a line does not pan.
- There are two levels of detail instead of a continuous zoom.
- A code reference is only shown and quoted: it does not open the file or an editor, or tell whether the file exists.
- Without hover (inside tmux, screen or Zellij) only the selected box shows its handles; its corners still connect.
- Some themes give two of the nine colors the same or a close shade; the kind is always written in the box at full detail.
- Up to 200 nodes, 400 edges and 50 groups.
- One diagram can be pinned at a time, in the terminal interface only; it cannot be scrolled or clicked.
- With a screen reader or a slow connection, set `diagramMotion` to `false`: each frame redraws the editor.

## Credits and license

The Command Center and the diagrams are ported from [Gentle Shell GPUI](https://github.com/Gentleman-Programming/gentle-shell-gpui) by Gentleman Programming and its contributors, under the MIT License. This is an independent port, not an official Gentleman Programming project.

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
