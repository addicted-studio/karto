import { createContext, useContext } from 'react'

/** True where a page is only read: the browser page behind a shared link. */
export const ReadOnly = createContext(false)
export const useReadOnly = (): boolean => useContext(ReadOnly)
