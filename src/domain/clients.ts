/**
 * Clients without cards: a folder of notes, one per client, with a few properties in the frontmatter, and a
 * Base over the folder that shows them as a table and as cards by status. Both are plain files the user
 * may change; Karto only makes them when they are missing.
 */

export const CLIENTS_FOLDER = 'Clients'
export const CLIENTS_BASE = `${CLIENTS_FOLDER}/Clients.base`
export const CLIENT_TEMPLATE_NAME = 'client'

/** Used when `templates/client.md` is not in the folder. The same placeholders as any template. */
export const CLIENT_TEMPLATE = `---
type: client
status: lead
channel: ""
last_contact: YYYY-MM-DD
next_step: ""
value: ""
---

# {{title}}

## Who

## What they need

## Log

- {{date}}: first contact
`

/** `Clients/Clients.base`: every note in the folder, a table sorted by last contact and cards by status. */
export const CLIENTS_BASE_TEXT = `filters:
  and:
    - file.inFolder("${CLIENTS_FOLDER}")
    - file.ext == "md"
properties:
  status:
    displayName: Status
  channel:
    displayName: Channel
  last_contact:
    displayName: Last contact
  next_step:
    displayName: Next step
  value:
    displayName: Value
views:
  - type: table
    name: All clients
    order:
      - file.name
      - status
      - channel
      - last_contact
      - next_step
      - value
    sort:
      - property: last_contact
        direction: DESC
  - type: cards
    name: By status
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - next_step
      - last_contact
`
