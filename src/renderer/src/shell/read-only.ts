import { createContext, useContext } from 'react'

/** True where a page is only read: the browser page behind a shared link. */
export const ReadOnly = createContext(false)
export const useReadOnly = (): boolean => useContext(ReadOnly)

/** The properties that may be changed all the same: what the link lets its reader change. */
const NOTHING: readonly string[] = []
export const Editable = createContext<readonly string[]>(NOTHING)
export const useEditable = (): readonly string[] => useContext(Editable)
