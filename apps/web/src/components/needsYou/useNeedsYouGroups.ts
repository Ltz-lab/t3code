import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";

import { useDelegatedUnderParent, useQuietThreadShells } from "../../state/entities";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { groupNeedsYouThreads } from "./needsYou.logic";

/** The listed threads in their Needs you, Working and Done groups, held through streaming ticks. */
export function useNeedsYouGroups() {
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  return groupNeedsYouThreads(shells, {
    delegatedUnderParent,
    lastVisitedAtOf: (shell) =>
      resolveThreadLastVisitedAt(
        shell.lastVisitedAt,
        localLastVisitedAtById[scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id))],
      ),
  });
}
