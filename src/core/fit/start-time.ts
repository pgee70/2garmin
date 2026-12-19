import { decodeFit, getNumber } from './codec'
import { FIELD, FIT_EPOCH_OFFSET, MESG } from './profile'

/**
 * Returns the activity start time as Unix epoch seconds: the first session's
 * start_time, falling back to the first record timestamp. Returns null when
 * the data is not a decodable FIT activity.
 */
export function readFitStartTime(data: Uint8Array): number | null {
  let file
  try {
    file = decodeFit(data)
  } catch {
    return null
  }
  for (const m of file.messages) {
    if (m.global !== MESG.session) continue
    const start = getNumber(m, FIELD.session.startTime)
    if (start !== null) return start + FIT_EPOCH_OFFSET
  }
  for (const m of file.messages) {
    if (m.global !== MESG.record) continue
    const ts = getNumber(m, FIELD.timestamp)
    if (ts !== null) return ts + FIT_EPOCH_OFFSET
  }
  return null
}
