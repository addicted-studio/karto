# ADR 0001: Editor approach

Date: 2026-11-01
Status: Accepted

## Context

Notes and tasks are ordinary Markdown files. Opening, searching, and indexing must not rewrite them. A status change may edit only the `flow` frontmatter block. Obsidian constructs, user fields, comments, key order, CRLF, and the body bytes have to survive. `@tiptap/markdown` is still beta, and a rich-text round trip is the usual way those bytes get lost.

## Decision

Stage 0 does not mount an editor. The write path is independent of any view:

- `yaml`'s Document/CST API parses the frontmatter and exposes source ranges.
- The editor replaces only scalar values inside the `flow` map, or appends a missing key at the end of that map.
- The body after the closing `---` is copied through unchanged.
- Invalid YAML is reported for that file and is not rewritten.
- CodeMirror 6 remains the planned source editor for 0.1. Tiptap stays a candidate until a separate round-trip suite passes. If that suite loses wiki-links, comments, or CRLF, the visual editor stays off for those documents.

## Stage 3

The note opens on one CodeMirror 6 surface. Live preview hides marks for headings, emphasis, inline code, Markdown links, bullet markers, and task checkboxes except on the active line or selection. Source stays available from the … menu and shows the file as it will be saved. Edits autosave through `state.sliceDoc()` and the same write service: about 700 ms after typing stops, and on blur, note switch, and window close. An unchanged open or close does not write. A clash still keeps both versions. CodeMirror stores a line break as one position; `sliceDoc()` joins lines with `\r\n` when the opened file contains CRLF, and with `\n` otherwise. `doc.toString()` always uses `\n`, so it is not the save path. The document bytes, including frontmatter, comments, wiki links, and CRLF, stay in the editor. Tiptap is still not used: a rich-text round trip would reserialize those bytes. The title field renames the file in place and does not rewrite those bytes.

## Consequences

Flow can change task metadata without adopting a serializer. The Stage 1 window is only a shell. A later visual editor has to call the same write service; it does not get its own save path.
