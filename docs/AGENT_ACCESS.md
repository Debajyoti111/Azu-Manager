# Connect AI assistants

On Windows, an assistant such as Claude can read and change your Questline data while the app
is open: "add a task to buy milk", "create a project for the garden", "what is due today?".
It is off until you turn it on, separately for each profile.

**Paused from 0.1.0-beta.16 on.** Assistant access is a Plus benefit, and Plus is still to come on
Windows. Until then the app refuses every request and adds no new connections. Connections made
earlier are kept. The rest of this page describes how it works when it is on.

## How it works

```
assistant  ->  azu-manager.exe mcp  ->  named pipe  ->  running Questline  ->  the same code
(MCP client)   (no window)              (your user only)                       the screens use
```

The assistant starts Questline's own program with the argument `mcp`. That copy opens no window
and no database. It passes each request to the Questline you have open, which checks it and
carries it out exactly as if you had tapped the screen, so XP, reminders, sync and the screens
all stay right.

If Questline is closed, or no profile is unlocked, the assistant is told to ask you to open it.
Nothing unlocks or starts by itself.

## Connect

Open Questline, then **Profile > Settings > Connect AI assistants**, choose **Turn on**, give the
connection a name and a level, and choose **Add connection**. The setup text is shown once.

Levels:

| Level | What the assistant may do |
| :--- | :--- |
| Read only | Look, change nothing |
| Read and add/edit (default) | Also add, edit, complete and restore |
| Everything, including moving to Trash | Also move tasks and notes to Trash and remove reminders |

Nothing an assistant can do deletes permanently.

### Claude Code

Copy the command, paste it into a terminal, press Enter. It looks like this:

```
claude mcp add --env QUESTLINE_TOKEN=<token> --transport stdio --scope user questline -- "<path to>\azu-manager.exe" mcp
```

Start Claude Code and say "add a task to buy milk". `claude mcp list` shows the connection.

### Claude Desktop: extension file

1. Choose **Save Claude Desktop extension**.
2. Double-click `questline.mcpb` (or drag it into Claude Desktop) and choose **Install**.
3. When asked for the connection token, paste the key from Questline.
4. Start a new chat and say "add a task to buy milk".

The file holds no token, so it gives nobody access. It names Questline's location with
`${HOME}` in place of your user folder, which Claude Desktop fills in, so your Windows user name
is not in it. (If Questline is installed outside your user folder, the file holds that full path.)

### Claude Desktop or another MCP client: configuration

In Claude Desktop: **Settings > Developer > Edit Config**. Add the `questline` entry under
`mcpServers`, save, quit Claude Desktop completely and open it again.

```json
{
  "mcpServers": {
    "questline": {
      "command": "C:\\path\\to\\azu-manager.exe",
      "args": ["mcp"],
      "env": { "QUESTLINE_TOKEN": "<token>" }
    }
  }
}
```

### Where this does not work

- **Claude on the web and on phones** can reach only remote connectors, so they cannot reach a
  program on your PC.
- **A Claude plugin's local server** loads in Claude Code and Cowork on the computer, not in
  ordinary Claude chat. For chat, use the extension file or the configuration above.
- **Android and the web version** of Questline have no assistant access. What an assistant adds
  on the PC reaches them through sync.

## Disconnect

- **Revoke** next to a connection ends its access at once, also for a session already open.
- **Turn off assistant access** cuts every connection. Turning it on again restores the ones you
  did not revoke.
- To tidy up the assistant: `claude mcp remove questline -s user`, remove the extension in Claude
  Desktop, or delete the configuration entry.

## Tools

Each tool is separate, so you can allow or block them one by one in your assistant.

The assistant is shown only the tools its level allows. It reads that list when it connects, so
after raising a level, restart the assistant. If Questline is closed at that moment, every tool is
listed; calls above the level are refused all the same.

| Level | Tools |
| :--- | :--- |
| Read | `get_day`, `get_day_loads`, `list_inbox`, `search_tasks`, `list_projects`, `get_project`, `list_project_tasks`, `list_milestones`, `get_task`, `list_habits`, `list_notes`, `get_note`, `list_trash`, `get_stats` |
| Add/edit | `create_task`, `update_task`, `complete_task`, `reopen_task`, `set_task_stage`, `set_habit_day`, `add_subtask`, `set_subtask_done`, `rename_subtask`, `add_reminder`, `create_project`, `update_project`, `add_link`, `create_milestone`, `set_milestone_done`, `create_note`, `add_diary_page`, `update_note`, `restore_task`, `restore_note`, `restore_item` |
| Trash | `trash_task`, `trash_note`, `trash_item`, `remove_subtask`, `remove_reminder` |

The catalog with every argument is `apps/desktop-mobile/src-tauri/crates/azu-agents/src/tools.json`.
Annotations mark reading tools `readOnlyHint`, and `destructiveHint` on tools that overwrite
text (`update_task`, `update_note`) or remove (the Trash level).

**Never available:** passwords, recovery keys, sync keys, switching or deleting profiles, sync or
cloud setup, backup and restore, the assistant access switch and connections, settings.
Nickname and theme are left out too.

**Subtasks:** `complete_task` refuses a task with open subtasks and names them. The assistant asks
you, then finishes them one by one or calls again with `include_subtasks`.

**Logs:** the text of a log is Markdown. `create_note` makes a note or a diary, and
`add_diary_page` adds a page to one.

**Not possible for assistants:** read or add the content of files and pictures (they see names,
types and sizes); change a project's picture or switch its files and diaries on or off; edit the
dates or names of a milestone; edit a link; delete anything permanently; search notes and tasks
together (`list_notes` has its own `query`); pause or end a habit.

## Limits

- Requests: 120 per minute per connection, 60 of them changes. At most 8 at once.
- A request not picked up by the app within 20 seconds is cancelled and **never applied later**.
  One that was picked up and runs past 30 seconds is reported as "may have been applied".
- `request_id` on the creating tools makes a retry safe for an hour, while Questline stays open
  (the memory is lost when the app closes).
- Lists return 50 items by default, 200 at most, and `truncated` says when there are more. A day's
  plan holds 200 per group. Project descriptions and note bodies are cut short in lists.
- A change reported as "may have been applied" keeps its `request_id`: repeating it returns the
  same answer and runs nothing.
- Messages: 1 MB in, 2 MB out. Protocol versions 2026-07-28, 2025-11-25, 2025-06-18 and
  2024-11-05. Not 2025-03-26, which requires JSON-RPC batches; such a client is offered 2025-11-25.
- Up to 10 connections per profile. The activity list keeps the last 30 calls (tool names only),
  each as running, done, not done, or "may have been applied". A call is logged before it runs.
- If the access file is damaged, assistants are refused. **Turn off assistant access** replaces
  it with an empty one; connections then have to be added again.
- One Windows user, one serving Questline window. A second window says assistants cannot
  connect through it.
- An update of Questline may ask to close the `azu-manager.exe` an assistant keeps running; quit
  the assistant first if the update stalls.
- The Microsoft Store (MSIX) package has a program path that changes with each update and may
  refuse to be started by another program. This has not been tested; use the installer version.
- The extension file has not been installed in a real Claude Desktop yet.
- An assistant's edit and an edit you are typing in an open editor can overwrite each other; the
  last save wins.

## Security

**What is trusted.** Your Windows account. A program already running as you can read your data
files and your assistant's settings, so no local scheme can keep it out; these measures keep out
everyone else and limit what a connected assistant can do.

- No network port. A Windows named pipe that only your user may open, refusing remote clients.
  Questline claims the name exclusively, and the `mcp` program checks that the pipe belongs to
  you before it sends the token.
- Each connection has its own random 256-bit token. Questline stores only its SHA-256, in
  `agent-access.json` in the profile folder. It is not synced and is not in backups.
- A token works only for the profile that made it, and only while that profile is open.
- Turning access on, adding a connection or raising its level asks for the profile password, if
  there is one, with the same slow-down on wrong guesses.
- Token, level, rate and argument shapes are checked in Rust; level and values are checked again
  before anything is written. Writes go through `TaskService`; there is no SQL or file tool.

**The token is stored by your assistant.** It goes into the assistant's configuration in plain
text (the extension keeps it as a sensitive value). The Claude Code command also leaves it in
your terminal history, and copying it puts it on the clipboard (and clipboard history, if on).
An environment variable is used rather than a program argument, so it does not appear in the
process list. If it leaks, revoke it.

**Your data leaves the PC through the assistant.** What an assistant reads is sent to its
provider under that provider's terms. Use "Read only", or do not connect, if that is not what you
want.

**Text can try to steer the assistant.** A task or note may contain something written to look
like an order (pasted from the web, or synced). The server tells the assistant to treat such text
as data, but that is not a guarantee. Keep approval prompts on for changing and Trash tools.

## Alternatives considered

- **A separate Node server on the database file.** Users would need Node; it would be a second
  writer skipping XP, sync changelog and reminders, or a second copy of those rules; and it would
  ignore the profile lock.
- **HTTP on localhost.** Any local user and, with mistakes, web pages could reach it; it needs
  origin checks and a free port. The pipe has an access list and no network surface.
- **A cloud API.** It would work from the web and phone, but needs a server holding personal data,
  accounts and hosting. It does not fit a local-first app.
- **The official Rust MCP SDK (`rmcp`).** Only tools over stdio are needed; a small layer avoids
  the extra dependencies and serves both the `initialize` versions and 2026-07-28.

## For developers

- `crates/azu-agents`: protocol, pipe, tokens, limits, extension file. No Tauri, no database.
- `src-tauri/src/agents.rs`: Settings commands and `agent_claim` / `agent_finish`.
- `packages/app-shell/src/agent-handler.ts`: what each tool does, over `AzuApi`.
- A new tool goes in `tools.json` and in `agent-handler.ts`; a test fails if they differ.
