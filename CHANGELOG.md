# Changelog

## 0.4.5 — 2027-01-02

- **Share is there for everyone.** Before, it showed only where sync or Claude on the web was set up.
- **Change a shared page together.** In Share, let the people with the link change statuses, dates and other properties. They move a card on the board or tick a box in the browser, and your notes follow. Changes made while your Karto is closed wait for you. The text stays read only.
- **Shared with me.** Add a page from its link, and it stays in the sidebar.

## 0.4.4 — 2026-12-29

- **Share a page by a link.** Send someone a link to a note or a content plan. They read it in the browser without an account: the page, its board, calendar and table, and every page inside it. They cannot change anything, and nothing above or beside the page is sent. The page is encrypted on your Mac and the key is only in the link. The link follows your changes while Karto is open, and Stop sharing turns it off. For now Share shows only where sync or Claude on the web is already set up.

## 0.4.3 — 2026-12-28

- **Universe.** Each project is an island with its name over it, in calmer colours. Names no longer cover each other, and notes with no links stand in rows under the map.
- **Notes.** A heading that repeats the note's name is no longer shown twice. The file keeps it. Quotes draw with a line down their side. A note without a title is called by its file name in search and Universe, not by its first section.
- **The path** to a note, folder or file stands in one row with Back. The Forward arrow is gone, ⌘] still works.
- **Updates.** When a new version is downloaded, the sidebar says so, with Restart and a link to what changed. Karto still never restarts by itself.
- **This Mac.** One click on the agents line shows every open agent, the working ones first. Each one is called by the name of its chat, not by its folder.
- **One Karto at a time.** Opening Karto again shows the one already open. Opened from the disk image, it offers to move to Applications.
- **First run.** One button to start. Then two steps: connect your AI app and send it one message. The agent takes the rules from your folder, brings in what it already knows about you and asks about the rest.
- **Moving in.** The agent asks where you kept notes before and offers to move them. Import from Notion and ChatGPT is also in Settings › Bring your notes.
- **Agents know what Karto can do.** Ask for a content plan, a tracker, a client list or a mind map, and a connected agent makes it with Karto's own board, calendar, table or canvas. A new tool, `karto_guide`, gives it the steps, and agents can now make views (`.base` files).

## 0.4.2 — 2026-12-27

- **Getting started.** Connect your AI apps, take a ready set of rules for them, start the first project and bring your notes, all from Home. The rules land in Pocket: drag the file into your AI app and it sets up the project with you.
- **A tour** shows what is where. To see it again: Settings › Take the tour.
- **More for agents.** They can create projects and tasks through Karto's MCP server.
- **Keep free.** Choose how much of the disk should stay free. Agents see it and clean up the files they made.
- **Side panel.** Agents at work shows who is working, on what task and at which step. It and This Mac can be hidden in Settings.
- **One look.** The same typefaces as karto.my, fewer text sizes and colours.

## 0.4.1 — 2026-12-27

The first beta for other people. The app was called Flow before this release.

- **Updates.** Karto finds new versions itself, downloads them in the background and installs them when it quits. Karto › Check for Updates asks right away.
- **Signed and notarized.** macOS opens the app without a warning.
- **Agents.** Claude Code, Codex, Claude and other clients connect through Karto's MCP server. Each project has its own rights: read, suggest, write notes, or full. Agents change notes at once and every version keeps who wrote it. Finished tasks wait in Review.
- **Pages and Bases.** Pages nest inside projects. A Base shows pages as a table, cards, a board or a calendar.
- **Canvas and Universe.** Mind maps and flowcharts in the JSON Canvas format, and a graph of all notes.
- **Obsidian folders** open as they are, with their boards, formulas, embeds, math, Mermaid and footnotes.
- **Tabs, Go to… and PDFs.** ⌘O finds a note, task or project, ⌘T opens a tab, PDFs open inside Karto.
- **Drag and drop in the sidebar.** Notes, pages and folders move between folders and projects. Links follow, and Undo puts them back.
- **Pocket** holds files for agents. **This Mac** shows running agent sessions.
- **Capture** from anywhere with ⌥Space. Quick add understands `#project`, `@agent` and `/due friday`.
- **Archive.** Done tasks move there a week after they are done.

Not in the beta: sync, and Claude on the web and phone.

## 0.3.0 — 2026-11-03

- Meetings from Daisy show inside projects.

## 0.2.0 — 2026-11-02

- Claude helpers, several helpers at once, and a queue.

## 0.1.0 — 2026-11-01

First useful release. Karto opens one folder on this computer, edits Markdown notes and tasks, and can run one Codex helper. A helper’s changes wait in Review until you accept them.

- Open or create a folder, browse it, and search notes. Karto does not upload the folder and does not rewrite files it only reads.
- Tasks, projects, Inbox, and the shared board (Backlog, In progress, Review, Done). A task is one file, shown in every view that matches it.
- Live Markdown: wikilinks, task checkboxes, Obsidian callouts, and images that live in the folder. A missing image says “Image not found”. Block ids stay in the file and stay out of the reading view.
- One named Codex helper. Start, watch, stop, answer a question, and accept or decline a diff. Accept does not mark the task Done. A failed or cancelled run does not become Done. After a crash, an open run is Unknown, not Idle, and Karto does not start it again.
- Closing the window while a helper is working asks whether to keep it running or quit and stop. Quit asks separately and does not leave the helper running.
- First launch explains the folder, that Codex is optional, and that Review waits for you.
- Previous versions of a note stay under Application Support. Settings can show the notes folder and the Karto data folder.
- Unsigned Apple Silicon `.app`, `.dmg`, and `.zip` packaging. Signing and notarization are optional and use your own credentials.

Not in 0.1: a live Claude or Grok helper, a queue, an MCP server, one-click agent connect, and Daisy meetings.
