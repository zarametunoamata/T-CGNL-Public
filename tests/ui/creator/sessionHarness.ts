import { useRef, useState } from 'react'
import {
  createCreatorSession,
  type CreatorSession,
} from '../../../src/ui/creator/creatorSession'

/**
 * Mirrors the compare-and-swap session ownership App gives CreatorApp: a stale
 * `commitSession(expected, next)` where `expected` is no longer current is a
 * no-op that returns false.
 */
export function useCommittableSession(
  create: () => CreatorSession = createCreatorSession,
): {
  session: CreatorSession
  commitSession: (expected: CreatorSession, next: CreatorSession) => boolean
  forceSession: (next: CreatorSession) => void
} {
  const [session, setSession] = useState<CreatorSession>(create)
  const ref = useRef(session)
  const commitSession = (expected: CreatorSession, next: CreatorSession): boolean => {
    if (ref.current !== expected) return false
    ref.current = next
    setSession(next)
    return true
  }
  const forceSession = (next: CreatorSession): void => {
    ref.current = next
    setSession(next)
  }
  return { session, commitSession, forceSession }
}
