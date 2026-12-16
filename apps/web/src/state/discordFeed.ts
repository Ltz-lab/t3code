import { createDiscordFeedAtoms } from "@t3tools/client-runtime/state/discordFeed";

import { connectionAtomRuntime } from "../connection/runtime";

export const discordFeedEnvironment = createDiscordFeedAtoms(connectionAtomRuntime);
