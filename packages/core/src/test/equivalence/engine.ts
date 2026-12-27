// The modules of one checkout that an equivalence run drives. Loaded by path,
// so that the engine of another checkout (an older commit in a worktree) runs
// under the very same harness; see runCase.ts.
import path from "node:path";
import type * as ChargePointFactory from "../../cp/infrastructure/charge-point/createChargePoint";
import type * as ExternalLimits from "../../cp/domain/charge-point/ExternalLimitStore";
import type * as Stepped from "../../cp/infrastructure/time/steppedTime";
import type * as Clock from "../../cp/shared/clock";
import type * as Scenario from "../behavior/runScenario";

export interface Engine {
  readonly createChargePoint: typeof ChargePointFactory.createChargePoint;
  readonly externalLimitsOf: typeof ExternalLimits.externalLimitsOf;
  readonly createSteppedTime: typeof Stepped.createSteppedTime;
  readonly ScaledClock: typeof Clock.ScaledClock;
  readonly startScenario: typeof Scenario.startScenario;
  readonly definition: typeof Scenario.definition;
}

/** The engine of the checkout at `root` (its dependencies installed). */
export async function loadEngine(root: string): Promise<Engine> {
  const src = path.join(path.resolve(root), "packages/core/src");
  const load = (file: string): Promise<unknown> => import(path.join(src, file));
  const [factory, limits, stepped, clock, scenario] = (await Promise.all([
    load("cp/infrastructure/charge-point/createChargePoint.ts"),
    load("cp/domain/charge-point/ExternalLimitStore.ts"),
    load("cp/infrastructure/time/steppedTime.ts"),
    load("cp/shared/clock.ts"),
    load("test/behavior/runScenario.ts"),
  ])) as [
    typeof ChargePointFactory,
    typeof ExternalLimits,
    typeof Stepped,
    typeof Clock,
    typeof Scenario,
  ];
  return {
    createChargePoint: factory.createChargePoint,
    externalLimitsOf: limits.externalLimitsOf,
    createSteppedTime: stepped.createSteppedTime,
    ScaledClock: clock.ScaledClock,
    startScenario: scenario.startScenario,
    definition: scenario.definition,
  };
}
