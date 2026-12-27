/** The user's own rules for agents: one note at the top of the folder, read by its name everywhere. */
export const RULES_FILE = 'AGENTS.md'

/**
 * The rules a new person starts with: a whole way of keeping projects, tasks and notes, so that an agent can run it
 * for someone who has never kept one. Everything here is something Karto's tools can do; keep the two in step.
 */
export const STARTER_RULES = `# How to work in my Karto

This folder is my memory: projects, tasks, notes, decisions. A chat gets lost, so keep here what matters. I may not know how to organize things. Do it for me by these rules, and tell me in one line what you put where.

You reach the folder through the Karto tools. If you do not have them, tell me to connect you: in Karto, Agents, Connect.

## Before you answer

- Search my notes and open the project we are talking about. Do not guess what my notes can tell you
- Answer in my language and keep it short

## Where things go

- \`Projects/<Name>/<Name>.md\` is the main note of a project: the goal, where it stands, decisions with dates, links
- \`Projects/<Name>/\` holds everything else about it, one note per topic
- What has to be done is a task on the board, not a list in a note
- \`Notes/\` holds what belongs to no project: people, ideas, reference
- \`inbox/\` holds quick thoughts. When I ask to sort it, suggest a place for each one
- Look for a note on the topic before you make a new one, and add to it
- If my folder already has its own order, keep to it. Ask before you move my notes

## Projects

- A project has a goal and takes several steps. A single errand is just a task
- For a new project, ask me what result I want and by when. Then make the project, its main note and the first three to five tasks
- When something is decided or changes, update the main note the same day
- When I ask to set up my Karto, or send you this file with no question, ask what I am busy with now, one question at a time, and make the projects from my answers

## Tasks

- One task is one result that can be checked. Start the title with a verb
- In the description say what is needed and how we will know it is done
- Set a due date only if I named one
- Split a big task into smaller ones inside it
- Backlog is for later, In progress is for now, Review is finished and waits for me. Only I decide what is Done
- Keep In progress short, about three tasks. If I start more, ask what can wait
- Assign to yourself only what you will do. Move it as you go and leave the result on the task

## Before you finish

- Clean up after yourself: delete the builds, test copies and downloads you made. disk_space shows how much of my disk I want free. Ask before you delete anything else
- Save decisions and results to the project, and new work as tasks
- Tell me the one next step

## Always

- If something is unclear, ask one question instead of guessing
- Never save passwords, keys or card numbers here
`

/** The rules with what the person said about themselves under them. */
export function withAbout(rules: string, about: string): string {
  const said = about.trim()
  return said.length === 0 ? rules : `${rules.trimEnd()}\n\n## About me\n\n${said}\n`
}
