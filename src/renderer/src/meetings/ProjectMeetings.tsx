import { useEffect, useState } from 'react'
import type { MeetingView } from '../../../shared/meetings'

/** The meetings a project got through its links, on the project's own board. */
export function ProjectMeetings(props: { projectId: string; onOpen?: (sourceId: string, meetingId: string) => void }) {
  const [meetings, setMeetings] = useState<MeetingView[]>([])
  useEffect(() => {
    let cancelled = false
    const load = (): void => {
      void window.flow?.meetingsSnapshot().then((snapshot) => {
        if (!cancelled) setMeetings(snapshot.meetings.filter((item) => item.type === 'meeting' && item.flowProjectId === props.projectId))
      })
    }
    load()
    const offRuns = window.flow?.onRunsChanged(load)
    const offVault = window.flow?.onVaultChanged(load)
    return () => {
      cancelled = true
      offRuns?.()
      offVault?.()
    }
  }, [props.projectId])
  if (meetings.length === 0) return null
  return (
    <section className="panel project-meetings" data-testid="project-meetings">
      <h2>Meetings</h2>
      <ul className="plain-list">
        {meetings.slice(0, 8).map((meeting) => (
          <li key={`${meeting.sourceId}:${meeting.id}`}>
            <button type="button" className="text-button" data-testid="project-meeting" data-meeting={meeting.id} onClick={() => props.onOpen?.(meeting.sourceId, meeting.id)}>
              {meeting.date ? `${meeting.date.slice(0, 10)} · ` : ''}{meeting.title}
            </button>
            {meeting.summary ? <p className="field-hint">{meeting.summary.length > 180 ? `${meeting.summary.slice(0, 180)}…` : meeting.summary}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  )
}
