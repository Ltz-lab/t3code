import { createFileRoute } from "@tanstack/react-router";

import { validateNeedsYouSearch } from "../components/needsYou/needsYouSearch";

export const Route = createFileRoute("/_chat/needs-you")({
  validateSearch: validateNeedsYouSearch,
});
