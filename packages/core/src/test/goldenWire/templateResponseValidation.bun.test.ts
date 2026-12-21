// #1167: the bundled templates, run against the fake CSMS exactly as in
// templateExpectations, judged by the CSMS-response validator. Any answer of
// the fake CSMS that is not valid OCPP is listed here with its reason, never
// silently accepted: the allowlist is the report.
import { describe, expect, test } from "bun:test";
import { validateCsmsResponses } from "../../cp/application/verification/csmsResponseValidation";
import type { Frame } from "../../cp/application/verification/ocpp";
import { scenarioTemplates } from "../../utils/scenarioTemplates";
import type { WireFrame } from "./FakeCsms";
import { payloadSourceOf, respondersOf, shorten } from "./expectationDriver";
import { OCPP_VERSION_STRING, Rig } from "./rig";
import { runTemplate } from "./scenarioCases";

const WINDOW_MS: Record<string, number> = {
  "full-charging-cycle": 6000,
  "full-charging-cycle-201": 6000,
  "status-triggered-actions": 1500,
  "multi-status-monitor": 3000,
  "smart-charging": 3500,
};

/** Wire frames as transcript frames, CALLERRORs included (`toFrames` drops them). */
function allFrames(frames: readonly WireFrame[]): Frame[] {
  return frames.flatMap((f, i): Frame[] => {
    const direction = f.dir === "CP>" ? "sent" : "received";
    const base = {
      direction,
      uniqueId: f.id,
      timestamp: new Date(i * 1000).toISOString(),
      raw: JSON.stringify(f),
    } as const;
    if (f.kind === "call") {
      return [
        { kind: "call", action: f.action ?? "", payload: f.payload, ...base },
      ];
    }
    if (f.kind === "result") {
      return [{ kind: "callresult", payload: f.payload, ...base }];
    }
    if (f.kind === "error") {
      // The fake CSMS records `{ code, description }` and always sends `{}`.
      const p = f.payload as { code?: string; description?: string };
      return [
        {
          kind: "callerror",
          errorCode: String(p?.code ?? ""),
          errorDescription: String(p?.description ?? ""),
          errorDetails: {},
          ...base,
        },
      ];
    }
    return [];
  });
}

describe("the fake CSMS answers the bundled templates with valid OCPP", () => {
  for (const t of scenarioTemplates) {
    const def0 = t.createScenario("CP", 1);
    const versions = (
      def0.ocppVersions?.includes("1.6") ? ["1.6"] : (def0.ocppVersions ?? [])
    ) as Array<"1.6" | "2.0.1" | "2.1">;
    for (const version of versions) {
      test.concurrent(
        `${t.id} (${version})`,
        async () => {
          const found: string[] = [];
          const rig = await Rig.create({
            version,
            responders: respondersOf(def0.csmsExpectations ?? {}),
          });
          try {
            await runTemplate(rig, t.id, {
              edit: shorten,
              payloadFor: payloadSourceOf(def0),
              windowMs: WINDOW_MS[t.id] ?? null,
            });
            await new Promise((r) => setTimeout(r, 0));
            await rig.csms.settle(400);
            const report = validateCsmsResponses(
              allFrames(rig.csms.frames),
              OCPP_VERSION_STRING[version],
            );
            for (const v of report?.violations ?? []) {
              found.push(
                `${v.action} ${v.kind}: ${v.issues.join("; ")} :: ${v.excerpt}`,
              );
            }
            expect(found).toEqual([]);
          } finally {
            await rig.dispose();
          }
        },
        120_000,
      );
    }
  }
});
