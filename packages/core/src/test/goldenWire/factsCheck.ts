import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import { connectorViewOf } from "../../cp/domain/connector/connectorFacts";
import { changesOf } from "../../cp/domain/connector/ConnectorRecord";
import { project16Status } from "../../station-kernel/projections";
import type { FakeCsms, WireFrame } from "./FakeCsms";

export interface FactMismatch {
  readonly frame: number;
  readonly at: string;
  readonly connectorId: number;
  readonly status: string;
  readonly projected: string;
  readonly facts: string;
}

/**
 * After every write to a connector's record, and on every frame the CSMS sees,
 * compare each connector's stored status with the OCPP 1.6 projection of its
 * facts (docs/analyses/station-core.md, M2 and M5).
 */
export function watchFacts(
  cp: ChargePoint,
  csms: FakeCsms,
  out: FactMismatch[],
): void {
  const check = (at: string): void => {
    for (const connector of cp.connectors.values()) {
      const { record } = connector;
      const projected = project16Status(connectorViewOf(record));
      if (projected === String(record.status)) continue;
      out.push({
        frame: csms.frames.length - 1,
        at,
        connectorId: connector.id,
        status: record.status,
        projected,
        facts: JSON.stringify(connectorViewOf(record)),
      });
    }
  };
  const previous = csms.onFrame;
  csms.onFrame = (frame: WireFrame) => {
    previous?.(frame);
    check(`${frame.dir} ${frame.action ?? frame.kind}`);
  };
  const { engine } = cp;
  const dispatch = engine.dispatch.bind(engine);
  engine.dispatch = (event) => {
    dispatch(event);
    if (event.type === "connector.write") {
      check(
        `write ${changesOf(event.write)
          .map((c) => c.kind)
          .join("+")}`,
      );
    }
  };
}
