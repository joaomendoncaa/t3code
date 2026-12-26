// oxlint-disable effecttsgo/node-builtin-import -- the viewed-thread sidecar is a synchronous best-effort mirror for local shells.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { HtmlPreviewTheme } from "@t3tools/contracts/preview";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";

/** Sidecar read by local launchers (shell-gpui) to flag threads open in a client. */
const VIEWED_THREADS_FILE = "viewed-threads.json";

const writeViewedThreads = (stateDir: string | undefined, threadIds: Iterable<string>) => {
  if (stateDir === undefined) return;
  const target = NodePath.join(stateDir, VIEWED_THREADS_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(temporary, `${JSON.stringify([...threadIds].sort())}\n`);
    NodeFS.renameSync(temporary, target);
  } catch {
    NodeFS.rmSync(temporary, { force: true });
  }
};

export class ThreadViewers extends Context.Service<
  ThreadViewers,
  {
    /** Counts a client viewing `threadId` until the enclosing scope closes. */
    readonly view: (threadId: string) => Effect.Effect<void, never, Scope.Scope>;
    readonly whenViewed: (threadId: string) => Effect.Effect<void>;
    readonly isViewed: (threadId: string) => boolean;
    readonly previewTheme: (threadId: string) => HtmlPreviewTheme | undefined;
    readonly watchPreviewTheme: (threadId: string, theme: HtmlPreviewTheme) => Stream.Stream<true>;
  }
>()("t3/orchestration-v2/ThreadViewers") {}

export const layer = Layer.effect(
  ThreadViewers,
  Effect.gen(function* () {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
    const stateDir = config?.stateDir;
    const viewers = new Map<string, number>();
    const waiting = new Map<string, Set<() => void>>();
    const previewThemes = new Map<string, Set<HtmlPreviewTheme>>();
    const publish = () => writeViewedThreads(stateDir, viewers.keys());
    publish();
    return ThreadViewers.of({
      view: Effect.fn("ThreadViewers.view")(function* (threadId: string) {
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            viewers.set(threadId, (viewers.get(threadId) ?? 0) + 1);
            publish();
            const listeners = waiting.get(threadId);
            if (listeners) {
              waiting.delete(threadId);
              for (const wake of listeners) wake();
            }
          }),
          () =>
            Effect.sync(() => {
              const remaining = (viewers.get(threadId) ?? 1) - 1;
              if (remaining > 0) viewers.set(threadId, remaining);
              else viewers.delete(threadId);
              publish();
            }),
        );
      }),
      whenViewed: Effect.fn("ThreadViewers.whenViewed")((threadId) =>
        Effect.callback<void>((resume) => {
          if (viewers.has(threadId)) return resume(Effect.void);
          const listeners = waiting.get(threadId) ?? new Set<() => void>();
          waiting.set(threadId, listeners);
          const wake = () => resume(Effect.void);
          listeners.add(wake);
          return Effect.sync(() => {
            listeners.delete(wake);
            if (listeners.size === 0 && waiting.get(threadId) === listeners)
              waiting.delete(threadId);
          });
        }),
      ),
      isViewed: (threadId) => viewers.has(threadId),
      previewTheme: (threadId) => [...(previewThemes.get(threadId) ?? [])].at(-1),
      // Once a viewer leaves, use the previous viewer's palette without persisting device settings.
      watchPreviewTheme: (threadId, theme) =>
        Stream.unwrap(
          Effect.acquireRelease(
            Effect.sync(() => {
              const active = previewThemes.get(threadId) ?? new Set<HtmlPreviewTheme>();
              const entry = { ...theme };
              active.add(entry);
              previewThemes.set(threadId, active);
              return { active, entry };
            }),
            ({ active, entry }) =>
              Effect.sync(() => {
                active.delete(entry);
                if (active.size === 0) previewThemes.delete(threadId);
              }),
          ).pipe(Effect.as(Stream.succeed(true as const).pipe(Stream.concat(Stream.never)))),
        ),
    });
  }),
);
