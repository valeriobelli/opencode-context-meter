/**
 * Request options with a 15 s deadline, created per call so each request gets its own timer.
 *
 * The client sets no deadline. The store allows one usage request in flight per session, so a
 * request that never settles would block every later refresh and `r`, and an export would never
 * fall back to the usage it already has. A timeout counts as a failure.
 */
export const requestDeadline = () => ({ signal: AbortSignal.timeout(15_000) })
