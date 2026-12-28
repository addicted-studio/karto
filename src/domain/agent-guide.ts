/**
 * What Karto can do, told to an agent at the moment it needs it. An agent that does not know Karto has a content
 * plan writes a plain note instead, so karto_guide lists the features by what a person asks for, and gives the exact
 * steps for one. Everything here is something Karto's tools can do; keep the two in step. The same features are
 * described for people at karto.my/docs, one page per `page`.
 */
import { contentPlanFiles } from './content-plan'
import { CLIENTS_BASE, CLIENTS_BASE_TEXT, CLIENT_TEMPLATE } from './clients'

export const DOCS_URL = 'https://karto.my/docs'

export interface GuideTopic {
  id: string
  /** What the person says that this answers. */
  when: string
  /** What Karto has for it. */
  use: string
  /** The page for people under karto.my/docs. */
  page: string
  text: string
}

const plan = contentPlanFiles('', 'Content plan')

export const GUIDE_TOPICS: readonly GuideTopic[] = [
  {
    id: 'content-plan',
    when: 'a content plan, a posting schedule, a social media or editorial calendar',
    use: 'pages for posts, shown as a board by status and a calendar by date',
    page: 'content-plan',
    text: `A content plan is a folder of pages, one page per post, and a view file beside it with the same name and .base at the end. The user sees a board by status, a calendar by date, a list of ideas and a table, and drags posts between columns and days.

1. Look for one first: vault_search "content plan", in the language of the notes too. If there is one, add posts to it. base_query on its .base file shows its folder, its columns and what is already planned.
2. Ask for what you cannot find in the notes: the channels, how often, the topics. One question at a time.
3. Choose the place: ${'`Projects/<Name>/Content plan`'} when the plan belongs to a project, else ${'`Content plan`'} at the top of the folder.
4. propose_note with the path ${'`<place>.base`'} and the text below. Put the real folder in file.inFolder.
5. propose_note for every post: ${'`<place>/<Post title>.md`'}. Properties at the top, the draft under them:

---
status: planned
date: 2027-01-15
platforms: [instagram, telegram]
format: carousel
---
The text of the post, the brief for the picture, links.

Karto shows the file name as the title, so do not repeat it as a heading on the first line. The same goes for every note.

status is idea, planned, draft, approved or posted. An idea has no date yet. Only the user makes a post approved or posted, unless they told you it is.
6. Tell the user where it is: open Content plan in Karto, the Plan and Calendar tabs.

Later, move a post with page_set_properties (status, date) and leave its text alone. Karto plans posts, it does not publish them.

The view file, for the folder "${plan.folder}":

${plan.baseText}`,
  },
  {
    id: 'views',
    when: 'a list with statuses or dates that is not tasks: a reading list, applications, inventory, a tracker, a database or a table of notes',
    use: 'a view: a folder of pages shown as a table, a board, a calendar, cards or a list',
    page: 'views',
    text: `A view is a .base file over a folder of pages. Each item is a page, each column is a property at the top of that page. Use it when the user wants to track many things of one kind. Things to do are tasks, not a view.

1. propose_note for each item: ${'`<Folder>/<Item>.md`'} with the same properties in each, such as status, date, price. Dates are YYYY-MM-DD.
2. propose_note with the path ${'`<Folder>.base`'}, beside the folder and named like it:

filters:
  and:
    - file.inFolder("Books")
    - file.ext == "md"
views:
  - type: kanban
    name: Board
    groupBy:
      property: status
      direction: ASC
    columns: [to read, reading, finished]
    order: [file.name, author]
  - type: calendar
    name: Calendar
    dateProperty: finished
    order: [file.name]
  - type: table
    name: All
    order: [file.name, status, author, finished]
    sort:
      - property: finished
        direction: DESC

- type is table, kanban (a board), calendar, cards or list. The first view is the one that opens
- order is the properties shown, file.name first. columns is the order of a board's columns, empty ones too
- a view can have its own filters, such as status == "reading"
- to read a view as the user sees it: base_query. To change an item: page_set_properties
- to put a view inside a note, write ![[Books.base]], or ![[Books.base#Board]] for one view`,
  },
  {
    id: 'clients',
    when: 'clients, leads, a simple CRM, people to follow up with',
    use: 'a page per client, shown as a table and as cards by status',
    page: 'views',
    text: `Karto keeps clients as pages in ${'`Clients/`'} with a view over them.

1. If ${CLIENTS_BASE} is not there, propose_note with that path and the view below.
2. propose_note for each client: ${'`Clients/<Name>.md`'}, from this template. status starts as lead. If the folder has templates/client.md, use that instead.
3. After a call or a message, update last_contact and next_step with page_set_properties and add a line to Log with propose_change.
4. When a next step has to be done by a day, also make it a task with task_create.

Template:

${CLIENT_TEMPLATE.replace('# {{title}}\n\n', '')}
The view, ${CLIENTS_BASE}:

${CLIENTS_BASE_TEXT}`,
  },
  {
    id: 'canvas',
    when: 'a mind map, a flowchart, a diagram, a scheme, a board of cards, "show me how it fits together"',
    use: 'a canvas the user can move around and edit',
    page: 'canvas',
    text: `propose_note with a path ending in .canvas. The tool's description has the format.

- For a mind map or a flowchart connect cards from parent to child and leave out x and y: Karto lays them out from left to right
- One idea per card, a few words. Put details in a note and add it as a file card with its path
- Name what a connection means with an edge's label, such as yes and no after a question
- Color a card 1 to 6 only when the color means something
- To change a canvas, read it with vault_read and send it whole with propose_change. Keep the x and y of the cards the user has placed
- To put a canvas inside a note, write ![[Name.canvas]]`,
  },
  {
    id: 'projects',
    when: 'a new project, a plan with a goal and several steps, "help me organize this"',
    use: 'a project with its own board, main note and pages',
    page: 'projects',
    text: `1. project_list. If the project is there, project_context gives its main note and open tasks.
2. If it is new, ask what result the user wants and by when, then project_create with the overview: the goal, where it stands, what is decided.
3. task_create for the first three to five steps, with the project_id.
4. Notes about the project go in ${'`Projects/<Name>/`'}, one per topic. A page inside a page is a note in the folder named like its parent: ${'`Projects/Shop/Suppliers.md`'} and ${'`Projects/Shop/Suppliers/Prices.md`'}.
5. When something is decided, update the main note with propose_change. What you did in a session goes to append_project_log.

What agents may do in a project is the user's choice, on the project's page. project_list shows it for each.`,
  },
  {
    id: 'tasks',
    when: 'a to-do, a reminder with a date, a checklist of work, "what should I do today"',
    use: 'tasks on a board: Backlog, In progress, Review, Done',
    page: 'tasks',
    text: `- Something to do is a task, not a line in a note. task_list first, so as not to add it twice
- task_create: the title starts with a verb, the description says how we know it is done. due_date only if the user named one
- Steps of a bigger task are tasks with parent_id
- for: "me" only for what you will do yourself. Move it to in_progress when you start, attach_result when you finish: it goes to Review and the user decides whether it is done
- Leave links to where the work happened with task_attach_link
- For "what should I do today", read task_list: overdue and due today first, then In progress`,
  },
  {
    id: 'notes',
    when: 'write this down, a document, meeting notes, a decision, a summary',
    use: 'Markdown notes linked to each other',
    page: 'notes',
    text: `- vault_search first and add to the note that is already there
- Link to other notes as [[Name]] or [[Folder/Name|shown text]]. Links build the user's graph, Universe
- Properties at the top of a note, between --- lines, are what views show and sort by
- Karto also shows checklists (- [ ]), tables, callouts (> [!note]), code, math ($…$), Mermaid diagrams, footnotes, and embeds: ![[picture.png]], ![[Note]], ![[Note#Heading]]
- A daily note is ${'`Daily/YYYY-MM-DD.md`'}
- Templates are the notes in ${'`templates/`'}. When the user has one for this kind of note, follow it
- Every change keeps the earlier version, so the user can go back`,
  },
  {
    id: 'meetings',
    when: 'what was said or agreed on a call',
    use: 'meetings recorded by Daisy, linked to projects',
    page: 'agents',
    text: `project_meetings lists the meetings of a project with their summaries, meeting_read gives one with its transcript. They need two things from the user: the meeting linked to the project, and this profile allowed to read meetings, in Karto, Agents. Turn what was agreed into tasks with task_create, and say which meeting it came from.`,
  },
]

export const GUIDE_IDS: readonly string[] = GUIDE_TOPICS.map((topic) => topic.id)

/** The one line every connected agent gets, before it has called anything. */
export const GUIDE_HINT = 'Karto has its own content plans, boards, calendars, tables, mind maps, flowcharts, projects and tasks. When the user asks for one of these, or to see something of theirs as a diagram, call karto_guide first and make it in Karto, not as a plain note, a file somewhere else or a drawing in the chat.'

export function guideIndex() {
  return {
    topics: GUIDE_TOPICS.map((topic) => ({ topic: topic.id, when_the_user_wants: topic.when, karto_has: topic.use })),
    next: 'Call karto_guide with a topic for the exact steps.',
    for_the_user: `${DOCS_URL} describes the same for people.`,
  }
}

export function guideTopic(id: string): { topic: string; how: string; for_the_user: string } | null {
  const topic = GUIDE_TOPICS.find((item) => item.id === id)
  return topic ? { topic: topic.id, how: topic.text, for_the_user: `${DOCS_URL}/${topic.page}` } : null
}
