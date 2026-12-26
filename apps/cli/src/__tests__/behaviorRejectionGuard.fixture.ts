// Run by behaviorRejectionGuard.bun.test.ts in a process of its own: two
// stations, one of them with a behavior whose un-awaited work throws.
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { registerBehaviorSource } from "@ocpp-cp-simulator/core/cp/application/engine/detachedWork";
import { runBehavior } from "@ocpp-cp-simulator/core/test/behavior/runBehavior";
import { installBehaviorRejectionGuard } from "../errorReporting";

if (process.argv[2] === "guard") installBehaviorRejectionGuard(process);
registerBehaviorSource("behaviorRejectionGuard.fixture");

const failing: Behavior = {
  api: 1,
  id: "fails-later",
  onCall: {
    GetConfiguration: {
      mode: "replace",
      handle: () => {
        void (async () => {
          await Promise.resolve();
          throw new Error("my own error");
        })();
        return { response: { configurationKey: [] } };
      },
    },
  },
};

const a = await runBehavior({ version: "1.6", behaviors: [failing] });
const b = await runBehavior({ version: "1.6", behaviors: [] });
const warned: string[] = [];
const warn = a.cp.logger.warn.bind(a.cp.logger);
a.cp.logger.warn = ((message: string, type?: unknown) => {
  warned.push(message);
  return (warn as (m: string, t?: unknown) => void)(message, type);
}) as never;

await a.call("GetConfiguration", {});
await a.advance(2_000);
await new Promise((resolve) => setTimeout(resolve, 50));
console.log(
  JSON.stringify({
    warned: warned.some((m) =>
      /not awaited failed and was dropped: my own error/.test(m),
    ),
    otherOnline: b.cp.isOnline(),
    otherAnswers: (await b.call("GetConfiguration", {})).kind,
  }),
);
await a.dispose();
await b.dispose();
