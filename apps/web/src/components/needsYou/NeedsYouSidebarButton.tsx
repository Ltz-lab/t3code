import { InboxIcon } from "lucide-react";

import { SidebarHeaderIconButton } from "../sidebar/SidebarThreadHeader";
import { Badge } from "../ui/badge";
import { useNeedsYouGroups } from "./useNeedsYouGroups";

/** The sidebar's way to the Needs you page, with how many threads wait on the user. */
export function NeedsYouSidebarButton({ onClick }: { onClick: () => void }) {
  const count = useNeedsYouGroups().needsYou.length;
  const label = count === 0 ? "Needs you" : `Needs you (${count})`;
  return (
    <SidebarHeaderIconButton label={label} size="footer" onClick={onClick}>
      <InboxIcon className="size-4" />
      {count > 0 ? (
        <span aria-hidden className="pointer-events-none absolute -top-0.5 -right-0.5">
          <Badge variant="warning" size="sm">
            {count > 99 ? "99+" : count}
          </Badge>
        </span>
      ) : null}
    </SidebarHeaderIconButton>
  );
}
