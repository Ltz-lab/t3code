// Speaks MCP JSON-RPC to `rea --mcp` over stdio; callers decode rea's results.
// The child's lifecycle runs on Node callbacks, so its idle timer is a Node timer too.
// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off globalTimersInEffect:off
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/** Pinned to match reaCatalog.json; `vp run rea:catalog` regenerates it. */
export const REA_PACKAGE = "rea-agents@6.8.0";
const MCP_PROTOCOL_VERSION = "2025-06-18";
const IDLE_SHUTDOWN_MS = 15 * 60 * 1_000;
const INITIALIZE_TIMEOUT_MS = 5 * 60 * 1_000;

/** rea could not start, exited, or the call was cancelled. Tool errors come back as results. */
export class ReaClientError extends Schema.TaggedError<ReaClientError>()("ReaClientError", {
  message: Schema.String,
}) {}

const isReaClientError = Schema.is(ReaClientError);

export class ReaClient extends Context.Service<
  ReaClient,
  {
    /** Calls one rea tool in `sessionKey`'s session, starting it on first use; returns rea's raw `CallToolResult`. */
    readonly call: (
      sessionKey: string,
      tool: string,
      args: unknown,
    ) => Effect.Effect<unknown, ReaClientError>;
  }
>()("t3/rea/ReaClient") {}

interface Pending {
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: ReaClientError) => void;
}

interface Session {
  readonly child: NodeChildProcess.ChildProcess;
  readonly pending: Map<number, Pending>;
  readonly ready: Promise<void>;
  nextId: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  inFlight: number;
}

/** `T3CODE_REA_COMMAND` overrides; otherwise the pinned package runs through npx. */
const reaCommand = (): { readonly command: string; readonly args: ReadonlyArray<string> } => {
  const override = process.env.T3CODE_REA_COMMAND?.trim();
  return override
    ? { command: override, args: ["--mcp"] }
    : { command: "npx", args: ["-y", REA_PACKAGE, "--mcp"] };
};

const unavailable = (message: string) => new ReaClientError({ message });

const make = Effect.fnUntraced(function* () {
  const sessions = new Map<string, Session>();

  const stop = (key: string, session: Session, reason: string) => {
    if (sessions.get(key) === session) sessions.delete(key);
    if (session.idleTimer !== undefined) clearTimeout(session.idleTimer);
    for (const pending of session.pending.values()) pending.reject(unavailable(reason));
    session.pending.clear();
    if (session.child.exitCode === null && session.child.signalCode === null) session.child.kill();
  };

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const [key, session] of sessions) stop(key, session, "T3 Code is shutting down.");
    }),
  );

  const send = (session: Session, message: object) => {
    session.child.stdin?.write(`${JSON.stringify(message)}\n`);
  };

  const request = (session: Session, method: string, params: object, signal?: AbortSignal) =>
    new Promise<unknown>((resolve, reject) => {
      const id = session.nextId++;
      session.pending.set(id, { resolve, reject });
      signal?.addEventListener(
        "abort",
        () => {
          if (!session.pending.delete(id)) return;
          send(session, {
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: id, reason: "The agent cancelled this call." },
          });
          reject(unavailable("Cancelled."));
        },
        { once: true },
      );
      send(session, { jsonrpc: "2.0", id, method, params });
    });

  const start = (key: string): Session => {
    const { command, args } = reaCommand();
    const child = NodeChildProcess.spawn(command, args, {
      stdio: ["pipe", "pipe", "ignore"],
      // Full output schemas are for discovery; T3 advertises its own.
      env: { ...process.env, REA_MCP_OUTPUT_SCHEMA_PROFILE: "off" },
    });
    let session!: Session;
    const ready = new Promise<void>((resolve, reject) => {
      child.once("error", (error) => reject(unavailable(`Could not start rea: ${error.message}`)));
      child.once("spawn", resolve);
    }).then(async () => {
      const timeout = AbortSignal.timeout(INITIALIZE_TIMEOUT_MS);
      await request(
        session,
        "initialize",
        {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "t3-code", version: "1" },
        },
        timeout,
      );
      send(session, { jsonrpc: "2.0", method: "notifications/initialized" });
    });
    session = { child, pending: new Map(), ready, nextId: 1, idleTimer: undefined, inFlight: 0 };
    // Initialization failures surface through `ready`; keep them from going unhandled meanwhile.
    ready.catch(() => stop(key, session, "rea failed to start."));

    NodeReadline.createInterface({ input: child.stdout! }).on("line", (line) => {
      let message: { id?: unknown; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof message.id !== "number") return;
      const pending = session.pending.get(message.id);
      if (pending === undefined) return;
      session.pending.delete(message.id);
      if (message.error !== undefined)
        pending.reject(unavailable(message.error.message ?? "rea rejected the request."));
      else pending.resolve(message.result);
    });
    child.once("exit", (code, signal) =>
      stop(
        key,
        session,
        `rea exited (${signal ?? `code ${code}`}). The next call starts it again.`,
      ),
    );
    sessions.set(key, session);
    return session;
  };

  const call = (sessionKey: string, tool: string, args: unknown) =>
    Effect.tryPromise({
      try: async (signal) => {
        const session = sessions.get(sessionKey) ?? start(sessionKey);
        if (session.idleTimer !== undefined) clearTimeout(session.idleTimer);
        session.idleTimer = undefined;
        session.inFlight++;
        try {
          await session.ready;
          return await request(
            session,
            "tools/call",
            { name: tool, arguments: args ?? {} },
            signal,
          );
        } finally {
          session.inFlight--;
          // Each thread keeps its open target between calls; release it once the thread goes quiet.
          if (session.inFlight === 0 && sessions.get(sessionKey) === session) {
            session.idleTimer = setTimeout(
              () => stop(sessionKey, session, "rea stopped after being idle."),
              IDLE_SHUTDOWN_MS,
            );
            session.idleTimer.unref();
          }
        }
      },
      catch: (cause) =>
        isReaClientError(cause)
          ? cause
          : unavailable(cause instanceof Error ? cause.message : String(cause)),
    });

  return ReaClient.of({ call });
});

export const layer = Layer.effect(ReaClient, make());
