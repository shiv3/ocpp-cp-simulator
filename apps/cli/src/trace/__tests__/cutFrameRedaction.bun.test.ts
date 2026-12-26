// A frame that is cut off (a truncateFrame fault, a malformedJson one, a log
// line cut for length) reaches the log, the trace file and the control-plane
// event stream; none of them may show the start of a secret.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, describe, expect, it } from "bun:test";
import { LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { describeFrame } from "@ocpp-cp-simulator/core/cp/domain/charge-point/wireFaults";
import { Rig } from "@ocpp-cp-simulator/core/test/goldenWire/rig";
import { TraceWriter } from "../TraceWriter";

const SECRETS = ["Zq7Xw9PkRm2VbN", "Hd4Ty8LcQs6WfJ", "Gp3Ke5NzUa9XrM"];
const FRAMES: Record<string, string> = {
  authorizationKey: `[2,"u1","ChangeConfiguration",{"key":"AuthorizationKey","value":"${SECRETS[0]}"}]`,
  basicAuthPassword: `[2,"u2","DataTransfer",{"basicAuthPassword":"${SECRETS[1]}","other":1}]`,
  setNetworkProfile: `[2,"u3","SetNetworkProfile",{"configurationSlot":1,"connectionData":{"messageTimeout":30,"apn":{"apn":"internet","apnPassword":"${SECRETS[1]}"},"vpn":{"server":"vpn.example","user":"u","password":"${SECRETS[2]}","key":"${SECRETS[0]}","type":"IKEv2"}}}]`,
};
const leaks = (text: string): string | null => {
  for (const secret of SECRETS) {
    for (let i = 0; i + 4 <= secret.length; i += 1) {
      if (text.includes(secret.slice(i, i + 4))) return secret.slice(i, i + 4);
    }
  }
  return null;
};

const rigs: Rig[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true });
});

const setup = async () => {
  const rig = await Rig.create({ version: "1.6", noConnect: true });
  rigs.push(rig);
  rig.cp.logger.enableTypes(LogType.WEBSOCKET);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cut-"));
  dirs.push(dir);
  const file = path.join(dir, "trace.jsonl");
  new TraceWriter(file).attach({
    cpId: "CP-GOLDEN",
    ocppVersion: "OCPP-1.6J",
    logger: rig.cp.logger,
  });
  const events: string[] = [];
  rig.cp.events.on("log", ({ message }) => events.push(message));
  return { rig, file, events };
};

describe("a cut frame in the log, the trace file and the event stream", () => {
  for (const [name, frame] of Object.entries(FRAMES)) {
    it(`${name}: cut at every byte, and a malformed frame`, async () => {
      const { rig, file, events } = await setup();
      const variants: string[] = [];
      for (let cut = 1; cut <= frame.length; cut += 1) {
        variants.push(frame.slice(0, cut));
      }
      variants.push(`${frame.slice(0, -1)}}`); // malformedJson
      for (const text of variants) {
        rig.cp.logger.info(`Sent: ${text}`, LogType.WEBSOCKET);
      }
      const logged = rig.cp.logger.getLogs().join("\n");
      expect(leaks(logged)).toBeNull();
      expect(leaks(events.join("\n"))).toBeNull();
      expect(leaks(fs.readFileSync(file, "utf8"))).toBeNull();
      expect(events.length).toBeGreaterThanOrEqual(variants.length);
    });

    it(`${name}: the fault log line cuts after it redacted`, () => {
      for (let cut = 1; cut <= frame.length; cut += 1) {
        expect(leaks(describeFrame(frame.slice(0, cut)))).toBeNull();
      }
      expect(leaks(describeFrame(frame))).toBeNull();
    });
  }
});
