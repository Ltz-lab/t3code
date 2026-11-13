import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

/** The thread the page shows; none means the first one waiting on the user. */
export interface NeedsYouSearch {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
}

export function validateNeedsYouSearch(raw: Record<string, unknown>): NeedsYouSearch {
  return typeof raw.environmentId === "string" &&
    raw.environmentId &&
    typeof raw.threadId === "string" &&
    raw.threadId
    ? {
        environmentId: raw.environmentId.slice(0, 200) as EnvironmentId,
        threadId: raw.threadId.slice(0, 200) as ThreadId,
      }
    : {};
}
