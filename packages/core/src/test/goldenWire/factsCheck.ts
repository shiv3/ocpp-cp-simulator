import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import { connectorViewOf } from "../../cp/domain/connector/connectorFacts";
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
 * On every frame the CSMS sees, compare each connector's stored status with
 * the OCPP 1.6 projection of its facts (docs/analyses/station-core.md, M2).
 */
export function watchFacts(
  cp: ChargePoint,
  csms: FakeCsms,
  out: FactMismatch[],
): void {
  const previous = csms.onFrame;
  csms.onFrame = (frame: WireFrame) => {
    previous?.(frame);
    for (const connector of cp.connectors.values()) {
      const { record } = connector;
      const projected = project16Status(connectorViewOf(record));
      if (projected === String(record.status)) continue;
      out.push({
        frame: csms.frames.length - 1,
        at: `${frame.dir} ${frame.action ?? frame.kind}`,
        connectorId: connector.id,
        status: record.status,
        projected,
        facts: JSON.stringify(connectorViewOf(record)),
      });
    }
  };
}
