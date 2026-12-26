/**
 * The tabs over Tasks: the built-in boards, Review (finished work waiting for a look, as a list) and the
 * person's own boards. Review is a screen of its own, so the tab goes there instead of to a board.
 */
import { ALL_BOARD_ID, PERSONAL_BOARD_ID, WORK_BOARD_ID } from '../../../shared/tasks'
import { navigate } from '../shell/navigate'
import { useWorkspaceActions } from './context'

export const REVIEW_TAB = 'review'

export function TaskTabs(props: { selected: string }) {
  const snapshot = useWorkspaceActions().snapshot
  const inReview = (snapshot?.tasks ?? []).filter((task) => task.status === 'review').length
  const boards = [
    { id: ALL_BOARD_ID, name: 'All', testId: 'board-tab-all' },
    { id: WORK_BOARD_ID, name: 'Work', testId: 'nav-work' },
    { id: PERSONAL_BOARD_ID, name: 'Personal', testId: 'nav-personal' },
    { id: REVIEW_TAB, name: inReview > 0 ? `Review ${inReview}` : 'Review', testId: 'board-tab-review' },
    ...(snapshot?.boards ?? []).filter((item) => item.kind === 'custom').map((item) => ({ id: item.id, name: item.name, testId: 'nav-custom-board' })),
  ]
  return (
    <div className="board-tabs" role="tablist" data-testid="board-tabs">
      {boards.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          className="board-tab"
          data-testid={tab.testId}
          aria-selected={tab.id === props.selected}
          onClick={() => navigate(tab.id === REVIEW_TAB ? { kind: 'reviews' } : { kind: 'board', boardId: tab.id })}
        >
          {tab.name}
        </button>
      ))}
    </div>
  )
}
