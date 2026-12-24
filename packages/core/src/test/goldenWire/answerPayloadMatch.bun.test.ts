// payload_match with `of: "response"` (schema 1.14) on a real run: the
// cert201-authorize-blocked template against the fake CSMS, which answers its
// Authorize as the template's expectations say (idTokenInfo.status Blocked).
import { expect, test } from "bun:test";
import { evaluateAssertions } from "../../cp/application/verification/ScenarioAssertions";
import type { AssertionSpec } from "../../cp/application/scenario/ScenarioTypes";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import { respondersOf, shorten } from "./expectationDriver";
import { Rig } from "./rig";
import { runTemplate } from "./scenarioCases";
import { toFrames } from "./toFrames";

test("an answer field is judged on the transcript of a template run", async () => {
  const id = "cert201-authorize-blocked";
  const def = scenarioTemplates
    .find((t) => t.id === id)!
    .createScenario("CP", 1);
  const rig = await Rig.create({
    version: "2.0.1",
    responders: respondersOf(def.csmsExpectations ?? {}),
  });
  try {
    const first = rig.csms.frames.length;
    await runTemplate(rig, id, { edit: shorten, windowMs: null });
    await rig.csms.settle(400);
    const frames = toFrames(rig.csms.frames.slice(first));
    const specs: AssertionSpec[] = [
      {
        id: "blocked",
        type: "payload_match",
        action: "Authorize",
        of: "response",
        payload: { idTokenInfo: { status: "Blocked" } },
      },
      {
        id: "accepted",
        type: "payload_match",
        action: "Authorize",
        of: "response",
        payload: { idTokenInfo: { status: "Accepted" } },
      },
    ];
    const [blocked, accepted] = evaluateAssertions(specs, frames);
    expect(blocked.status).toBe("passed");
    expect(blocked.frameRefs).toHaveLength(2);
    expect(accepted.status).toBe("failed");
    expect(accepted.detail).toMatch(
      /^answer to Authorize \(uniqueId=[^)]+\): field idTokenInfo\.status: expected "Accepted", got "Blocked"$/,
    );
  } finally {
    await rig.dispose();
  }
}, 60_000);
