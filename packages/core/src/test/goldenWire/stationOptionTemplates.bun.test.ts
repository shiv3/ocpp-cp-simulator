// The station-option-* templates set an option for the length of the run and
// judge what the station then does. templateExpectations.bun.test.ts shows a
// run with the option in force passes; this file shows that the same run with
// the option neutralised (the node writes the default) fails, by the run
// itself or by one of its assertions.
import { describe, expect, test } from "bun:test";
import { evaluateAssertions } from "../../cp/application/verification/ScenarioAssertions";
import type { AssertionSpec } from "../../cp/application/scenario/ScenarioTypes";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import { payloadSourceOf, respondersOf, shorten } from "./expectationDriver";
import { Rig } from "./rig";
import { runTemplate } from "./scenarioCases";
import { toFrames } from "./toFrames";

/** What the node writes when the option is not in force. */
const DEFAULT_VALUE: Record<string, string> = {
  "boot.onReconnect": "spec",
  "reservations.lostOn": "",
};

for (const id of [
  "station-option-boot-every-reconnect-201",
  "station-option-switch-mid-run-201",
  "station-option-reservation-lost-on-boot-201",
]) {
  describe(id, () => {
    test("fails when the option is not in force", async () => {
      const def0 = scenarioTemplates
        .find((t) => t.id === id)!
        .createScenario("CP", 1);
      const rig = await Rig.create({
        version: "2.0.1",
        responders: respondersOf(def0.csmsExpectations ?? {}),
      });
      try {
        const first = rig.csms.frames.length;
        let runError: unknown;
        try {
          await runTemplate(rig, id, {
            payloadFor: payloadSourceOf(def0),
            windowMs: null,
            edit: (def) => {
              shorten(def);
              for (const node of def.nodes) {
                if (node.type !== "stationOption") continue;
                const data = node.data as { option: string; value: string };
                data.value = DEFAULT_VALUE[data.option];
              }
            },
          });
        } catch (error) {
          runError = error;
        }
        await rig.csms.settle(400);
        const results = evaluateAssertions(
          (def0.assertions ?? []) as AssertionSpec[],
          toFrames(rig.csms.frames.slice(first)),
        );
        const failedAssertion = results.some((r) => r.status !== "passed");
        expect(runError !== undefined || failedAssertion).toBe(true);
        // Which of the two is told, so a change of the template shows.
        if (id.endsWith("reservation-lost-on-boot-201")) {
          expect(runError).toBeDefined();
        }
      } finally {
        await rig.dispose();
      }
    }, 120_000);
  });
}
