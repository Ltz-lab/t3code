import {
  type DiscordFeedMessage,
  type DiscordFeedState,
  type DiscordFeedStreamEvent,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import { createEnvironmentRpcCommand, createEnvironmentSubscriptionAtomFamily } from "./runtime.ts";

/** Fork-only: the live Discord feed the server relays (see contracts/discordFeed.ts). */
export function applyDiscordFeedEvent(
  state: DiscordFeedState | null,
  event: DiscordFeedStreamEvent,
): DiscordFeedState | null {
  if (event.type === "snapshot") return event.state;
  if (state === null) return null;
  switch (event.type) {
    case "message": {
      const { message } = event;
      const current = state.messages[message.channelId] ?? [];
      const index = current.findIndex((entry) => entry.id === message.id);
      let next: DiscordFeedMessage[];
      if (index >= 0) {
        next = current.slice();
        next[index] = message;
      } else {
        next = [...current, message].sort(compareMessageIds);
      }
      return { ...state, messages: { ...state.messages, [message.channelId]: next } };
    }
    case "delete": {
      const current = state.messages[event.channelId];
      if (!current) return state;
      return {
        ...state,
        messages: {
          ...state.messages,
          [event.channelId]: current.filter((entry) => entry.id !== event.id),
        },
      };
    }
    case "typing":
      return { ...state, typing: event.typing };
    case "bots":
      return { ...state, bots: event.bots };
    case "account":
      return { ...state, account: event.account };
    case "connection":
      return { ...state, connection: event.connection };
  }
}

/** Snowflake order without BigInt: longer ids are newer, then lexical. */
export function compareMessageIds(
  left: { readonly id: string },
  right: { readonly id: string },
): number {
  if (left.id.length !== right.id.length) return left.id.length - right.id.length;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function createDiscordFeedAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    feed: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-data:discord-feed",
      subscribe: (_input: null) =>
        subscribe(WS_METHODS.subscribeDiscordFeed, {}).pipe(
          Stream.scan((): DiscordFeedState | null => null, applyDiscordFeedEvent),
          // The scan seed is not a server snapshot.
          Stream.filter((state): state is DiscordFeedState => state !== null),
        ),
    }),
    action: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:discord-feed:action",
      tag: WS_METHODS.discordFeedAction,
    }),
    history: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:discord-feed:history",
      tag: WS_METHODS.discordFeedHistory,
    }),
  };
}
