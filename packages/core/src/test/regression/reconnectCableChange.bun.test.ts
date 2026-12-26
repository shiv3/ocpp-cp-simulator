// OCPP 2.0.1 B04.FR.02 / G01: a link loss that the station resumes without a
// BootNotification reports the status the station has when the link is back.
// A cable plugged or pulled while the station was offline decides it; the
// status the connector had at the drop does not.
import { expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { Rig } from "../goldenWire/rig";
import type { WireFrame } from "../goldenWire/FakeCsms";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const statuses = (frames: readonly WireFrame[]) =>
  frames
    .filter((f) => f.dir === "CP>" && f.action === "StatusNotification")
    .map((f) => (f.payload as { connectorStatus?: string }).connectorStatus);

async function offlineWindow(
  before: (rig: Rig) => void,
  during: (rig: Rig) => void,
) {
  const rig = await Rig.create({ version: "2.0.1" });
  await rig.cp.configuration.applyChange("OfflineThreshold", "3600");
  before(rig);
  await rig.csms.settle();
  // The CSMS's answer to the plug-in's StatusNotification is the last thing
  // the station needs before the drop.
  await sleep(300);
  const mark = rig.csms.frames.length;
  rig.csms.dropConnection();
  while (rig.cp.bootAccepted) await sleep(10);
  during(rig);
  await rig.reconnected();
  await rig.csms.settle();
  return { rig, after: rig.csms.frames.slice(mark) };
}

test("a cable plugged in while offline is reported Occupied after the reconnect", async () => {
  const { rig, after } = await offlineWindow(
    () => undefined,
    (r) => r.cp.evPlugIn(1),
  );
  try {
    expect(after.filter((f) => f.action === "BootNotification")).toHaveLength(
      0,
    );
    expect(statuses(after)).toEqual(["Occupied"]);
    expect(rig.cp.getConnector(1)?.status).toBe(OCPPStatus.Preparing);
  } finally {
    await rig.dispose();
  }
}, 30_000);

test("a cable pulled while offline is reported Available after the reconnect", async () => {
  const { rig, after } = await offlineWindow(
    (r) => r.cp.evPlugIn(1),
    (r) => r.cp.evDisconnected(1),
  );
  try {
    expect(statuses(after)).toEqual(["Available"]);
    expect(rig.cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
  } finally {
    await rig.dispose();
  }
}, 30_000);

test("a cable left as it was reports nothing new that the CSMS does not know", async () => {
  const { rig, after } = await offlineWindow(
    () => undefined,
    () => undefined,
  );
  try {
    expect(statuses(after)).toEqual([]);
    expect(rig.cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
  } finally {
    await rig.dispose();
  }
}, 30_000);
