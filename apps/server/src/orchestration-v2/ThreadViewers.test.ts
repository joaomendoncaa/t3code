// oxlint-disable effecttsgo/node-builtin-import -- the test reads the sidecar directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../config.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const layerTest = ThreadViewers.layer.pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-viewers-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
);

describe("ThreadViewers", () => {
  it.effect("mirrors viewed thread ids to the local sidecar", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const viewers = yield* ThreadViewers.ThreadViewers;
      const sidecar = NodePath.join(config.stateDir, "viewed-threads.json");
      const read = () => JSON.parse(NodeFS.readFileSync(sidecar, "utf8"));

      expect(read()).toEqual([]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* viewers.view("thread-a");
          expect(read()).toEqual(["thread-a"]);
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* viewers.view("thread-b");
              yield* viewers.view("thread-a");
              expect(read()).toEqual(["thread-a", "thread-b"]);
            }),
          );
          expect(read()).toEqual(["thread-a"]);
        }),
      );
      expect(read()).toEqual([]);
    }).pipe(Effect.provide(layerTest)),
  );
});
