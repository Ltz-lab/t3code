import { useNavigate } from "@tanstack/react-router";
import { InboxIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useLayoutPane } from "~/layout/layoutPaneContext";
import { useLayoutPageLocation } from "~/layout/pageNavigation";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { PANE_BODY_UNDER_HEADER_CLASS } from "../PaneNotch";
import { SettingsPaneHeader, SettingsTabNotch } from "../settings/SettingsTabNotch";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import type { NeedsYouEntry } from "./needsYou.logic";
import { NeedsYouDetail } from "./NeedsYouDetail";
import { needsYouEntryKey, NeedsYouList } from "./NeedsYouList";
import { validateNeedsYouSearch, type NeedsYouSearch } from "./needsYouSearch";
import { useNeedsYouGroups } from "./useNeedsYouGroups";

const SCROLL_BODY_CLASS = cn(
  "scrollbar-gutter-both min-h-0 overflow-x-hidden overflow-y-auto",
  PANE_BODY_UNDER_HEADER_CLASS,
);

/** Every thread at a glance, with the ones waiting on the user first, and one of them in plain words. */
export function NeedsYouPage() {
  const { visible } = useLayoutPane();
  const location = useLayoutPageLocation();
  const search = validateNeedsYouSearch(location.search);
  const navigate = useNavigate({ from: "/needs-you" });
  const groups = useNeedsYouGroups();
  const entries = [...groups.needsYou, ...groups.working, ...groups.done];
  const chosen =
    search.environmentId === undefined
      ? undefined
      : entries.find(
          (entry) =>
            entry.shell.environmentId === search.environmentId &&
            entry.shell.id === search.threadId,
        );
  const selected = chosen ?? groups.needsYou[0] ?? null;
  const select = (entry: NeedsYouEntry) =>
    void navigate({
      to: "/needs-you",
      search: (): NeedsYouSearch => ({
        environmentId: entry.shell.environmentId,
        threadId: entry.shell.id,
      }),
      replace: true,
    });

  return (
    <SidebarInset className="h-full min-h-0 overflow-hidden overscroll-y-none">
      <div
        {...workspaceAreaProps("needs-you", 1, "Needs you")}
        className="@container/needs-you flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <SettingsPaneHeader transparent>
          <SettingsTabNotch
            title="Needs you"
            icon={<InboxIcon aria-hidden className="size-3.5 shrink-0 text-foreground" />}
          >
            <h1 className="min-w-0 truncate">Needs you</h1>
          </SettingsTabNotch>
        </SettingsPaneHeader>
        <div className="flex min-h-0 flex-1 flex-col @2xl/needs-you:flex-row">
          <nav
            aria-label="Threads"
            data-surface-reaches-under-header=""
            className={cn(
              SCROLL_BODY_CLASS,
              "max-h-[40%] shrink-0 border-b border-border @2xl/needs-you:max-h-none @2xl/needs-you:w-80 @2xl/needs-you:border-e @2xl/needs-you:border-b-0",
            )}
          >
            <div className="px-3 pt-under-header-4 pb-6">
              <NeedsYouList
                groups={groups}
                selectedKey={selected === null ? null : needsYouEntryKey(selected)}
                onSelect={select}
              />
            </div>
          </nav>
          <div
            data-surface-reaches-under-header=""
            className={cn(SCROLL_BODY_CLASS, "flex flex-1 flex-col pt-under-header-6")}
          >
            {selected === null ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>Nothing needs you</EmptyTitle>
                  <EmptyDescription>
                    When an agent stops and waits on you, it shows up here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <NeedsYouDetail
                key={needsYouEntryKey(selected)}
                entry={selected}
                active={visible}
                onAnswered={() => select(selected)}
              />
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
