# Linked Sources 1

A small, open contract for showing one app's items inside another, local-first. Daisy (meetings) → Flow (projects) is the first pair; the contract names neither, so any app that keeps its data as files can be a source, and any app can be a reader.

Status: draft, 2026-11-02. Reader: Flow 0.3. First source: Daisy.

## Principles

1. **Files are the interface.** A reader reads a folder. No server, no running app, no network. It works offline, after the source app is quit or uninstalled, and in a backup.
2. **The source owns its folder; a reader never writes there.** Not content, not mtimes, not new files. Everything a reader decides — links, exceptions, dismissals — lives in the reader's own storage.
3. **Identity, never paths or names.** Every item and every project has an id that does not change when it is moved, renamed, or regrouped. Paths and names are for display and are re-read every scan.
4. **Native files stay native.** The source keeps its own file format. One manifest says where items are and which of its fields mean what. Existing files need no rewrite.
5. **Unknown is ignored, not an error.** Readers skip unknown keys and types; sources may add fields at any time. The version changes only for breaking changes.
6. **Reading needs nothing live; acting may.** Opening an item in its app is a URL. Asking the app something is its MCP server. Neither is needed to read.

## The manifest

`.linked-source.json` at the root of the source's folder, written atomically (temporary file, then rename) whenever anything in it changes. Example for Daisy, at `<vault>/Daisy/.linked-source.json`:

```jsonc
{
  "spec": "linked-source/1",
  "source": {
    "id": "6f0c…",                 // stable for this library; a new library gets a new id
    "app": "io.mydaisy.Daisy",     // reverse-DNS of the app
    "name": "Daisy",
    "open_item": "daisy://session/{id}",   // optional URL template
    "open_project": "daisy://project/{id}" // optional
  },
  "items": [
    {
      "type": "meeting",                         // meeting | note | document | message | task | other
      "files": ["Sessions/*/transcript.md", "Projects/**/transcript.md"],
      "id": "dirname",                           // "dirname", "filename", or "field:<key>"
      "fields": {
        "title": "title",
        "date": "started",                       // ISO-8601
        "duration_sec": "duration_sec",
        "project": "daisy_folder",               // the value that names the item's project (see projects)
        "company": "daisy_tag",
        "people": "daisy_event_attendees",
        "emails": "daisy_event_emails"
      },
      "summary": [
        { "json": "summary.json", "pointer": "/summary" },
        { "heading": "## Summary" }
      ],
      "text": { "after_heading": "## Transcript" },
      "busy_if_exists": ".recording",            // being written; show, do not index yet
      "type_rules": [                            // first match wins; no match keeps "type"
        { "if": { "daisy_demo": "true" }, "type": "hidden" },
        { "if": { "daisy_screenshot_note": "true" }, "type": "note" },
        { "if": { "daisy_kind": "note" }, "type": "note" },
        { "if": { "daisy_kind": "rehearsal" }, "type": "hidden" },
        { "if": { "daisy_kind": "recording" }, "type": "meeting" },
        { "if": { "daisy_folder": "notes" }, "type": "note" }
      ]
    }
  ],
  "projects": [
    { "id": "4b1e…", "key": "acme inc", "name": "Acme Inc", "parent": null, "aliases": ["Acme"] },
    { "id": "inbox", "key": "inbox", "name": "Inbox", "parent": null, "system": true }
  ],
  "state": { "moving": false }                   // true while the source reorganises its files
}
```

### Fields a reader understands

| Shared field | Meaning |
| --- | --- |
| `title`, `date`, `duration_sec` | display |
| `project` | the item's project, as the project's `key` |
| `company`, `people`, `emails` | signals for suggesting links |
| `type_rules` | the source's own markers mapped to a shared type, or `hidden` (never shown, never counted) |

Frontmatter is read with the source's documented rule. For Daisy that is “split at the first `:`”, and the quoted-string escapes are reversed (`session-format.md` §3.1). The reader reads only the frontmatter, the summary it is pointed at, and the text after the named heading.

### Projects

`projects` is the source's registry. `id` never changes, with one allowed exception: a source that synchronises between devices may find that two of them gave one project different ids before they first met, and keep the earlier; the later id then disappears once. A reader that remembered each id's `key` finds the project again. `key` is what items carry today and may change on rename; keys compare without case (an older item may carry `Work` for the project `work`). While a rename moves items, the old and the new key may both be listed with the same `id`. A reader resolves `project` through `key` to `id` on every scan, and stores only `id`. So a rename that rewrites every item's key does not touch the reader's links.

A source moving its files to a new folder may leave two folders with the same `source.id` for a while, both saying `moving`; a reader treats them as one source and shows each item once.

A source with no stable project ids may omit `projects`. A reader then uses the key as the id and treats a key change as a new project. It may still detect the change heuristically, like Flow’s Daisy profile below, and asks the user before carrying a link over.

### Identity

An item is `(source.id, item id)`. Item ids must be unique within a source and must survive moves between folders. A project is `(source.id, project id)`.

## Reader rules

- Scan only what `files` matches. Skip hidden entries other than the manifest. Never follow symlinks out of the source folder.
- A file that is present but not downloaded (iCloud, `.icloud` placeholder) is “not available”, not deleted.
- A folder with `busy_if_exists` present is shown as in progress and is not indexed.
- While `state.moving` is true, or until two scans in a row agree, an item that disappeared is not treated as deleted.
- Links and exceptions are stored by id in the reader's own data: in Flow, `.flow/links.json`.

## Without a manifest: built-in profiles

A reader may ship the manifest for a known app as a built-in profile and use it when a folder has no manifest of its own. Flow ships one for Daisy's current files: `Daisy/Sessions/*/transcript.md`, with project as the slug and no registry. That works with every Daisy library today. When Daisy writes its own manifest, Flow prefers it, gets stable project ids and names, and keeps its links: a link made on a slug moves to the project whose key that slug is.

## What a source has to do

To be read: write the manifest. Nothing in the item files changes.

For Daisy concretely:

1. Write `Daisy/.linked-source.json` at the library base, atomically, when the base is chosen and whenever projects change. The `items` block is static. `projects` comes from the project list Daisy already keeps in its preferences.
2. Give each project a stable id (a UUID kept with the project in preferences and iCloud KVS). Today a project is only its slug.
3. Register the URL scheme `daisy://session/<id>` (and `daisy://project/<id>`) so a reader can open an item in Daisy.
4. Set `state.moving` while moving sessions between folders, for example in a later migration to per-project folders.

`session-format.md` gains a section about the manifest. The session format itself does not change.

## Readers can be sources too

The same contract runs the other way. Flow can publish its projects and tasks as a source, so Daisy could suggest a Flow project for a meeting. That is not part of Flow 0.3.
