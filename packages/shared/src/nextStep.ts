export const NEXT_STEP_TOOL_NAME = "t3_next_step";

export const NEXT_STEP_LIMITS = {
  summary: 200,
  line: 160,
  lines: 5,
  label: 32,
  message: 600,
  actions: 3,
} as const;

export interface NextStepAction {
  readonly label: string;
  /** Sent as the user's next message when the button is pressed. */
  readonly message: string;
}

export interface NextStepCard {
  readonly summary: string;
  readonly done: ReadonlyArray<string>;
  readonly waiting: ReadonlyArray<string>;
  readonly actions: ReadonlyArray<NextStepAction>;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : undefined;

const lines = (value: unknown) =>
  Array.isArray(value)
    ? value
        .slice(0, NEXT_STEP_LIMITS.lines)
        .flatMap((line) => text(line, NEXT_STEP_LIMITS.line) ?? [])
    : [];

/** Reads a card from stored tool output, dropping anything malformed instead of failing. */
export function readNextStepCard(value: unknown): NextStepCard | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const card = value as Record<string, unknown>;
  const summary = text(card.summary, NEXT_STEP_LIMITS.summary);
  if (summary === undefined) return undefined;
  const actions = Array.isArray(card.actions)
    ? card.actions.slice(0, NEXT_STEP_LIMITS.actions).flatMap((action) => {
        if (typeof action !== "object" || action === null) return [];
        const { label, message } = action as Record<string, unknown>;
        const safeLabel = text(label, NEXT_STEP_LIMITS.label);
        const safeMessage = text(message, NEXT_STEP_LIMITS.message);
        return safeLabel === undefined || safeMessage === undefined
          ? []
          : [{ label: safeLabel, message: safeMessage }];
      })
    : [];
  return { summary, done: lines(card.done), waiting: lines(card.waiting), actions };
}

export const nextStepCardsEqual = (left: NextStepCard, right: NextStepCard) =>
  JSON.stringify(left) === JSON.stringify(right);
