import type {
  Behavior,
  BehaviorParams,
} from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { checkFirmwareSigningCertificate } from "../../../domain/security/signingCertificate";
import { LogType } from "../../../shared/Logger";
import { deriveFirmwareVersion } from "./firmwareVersion";
import {
  ON_CONNECTION_LOSS_PARAM,
  RestartDownload,
  statusReporter,
  waitUntilBack,
  watchLinkLoss,
} from "./firmwareOutage";

/** The knobs of the simulated update; the defaults are the former constants. */
const PARAMS: BehaviorParams = {
  schema: {
    type: "object",
    properties: {
      stepMs: {
        type: "integer",
        minimum: 0,
        maximum: 3_600_000,
        title: "Step (ms)",
        description: "Time between two statuses of the update",
      },
      bumpVersion: {
        type: "boolean",
        title: "Bump version",
        description:
          "After Installed the station runs the new firmware: the firmwareVersion of the next BootNotification is the version in the file name of firmware.location, else the current version incremented (docs/entities/default-behaviors.md). This train never reboots, so the next boot is the operator's or a Reset",
      },
      onConnectionLoss: ON_CONNECTION_LOSS_PARAM,
    },
  },
  defaults: { stepMs: 2000, bumpVersion: false, onConnectionLoss: "continue" },
};

interface SignedUpdateFirmwareRequest {
  requestId: number;
  retries?: number | null;
  retryInterval?: number | null;
  firmware: {
    location?: string;
    retrieveDateTime: string;
    installDateTime?: string;
    signingCertificate?: unknown;
  };
}

/**
 * The default behavior of SignedUpdateFirmware.req (OCPP 1.6 Security
 * Whitepaper): the response is `Accepted` and goes out at once; once it
 * settled, the station walks Downloading → Downloaded → SignatureVerified →
 * Installing → Installed with SignedFirmwareStatusNotification, two seconds
 * apart from `retrieveDateTime`, carrying the request's `requestId` on every
 * notification, and ends with a `FirmwareUpdated` SecurityEventNotification
 * (L01.FR.33). The `signingCertificate` is validated before the request is
 * accepted (L01.FR.23): one that does not parse, is outside its validity
 * period or is not issued by an installed ManufacturerRootCertificate is
 * answered `InvalidCertificate` (L01.FR.24), no train runs, and an
 * `InvalidFirmwareSigningCertificate` SecurityEventNotification follows
 * (L01.FR.02). No signature is verified (there is no binary to fetch), so
 * `SignatureVerified` always fires. A request that arrives while a train runs
 * cancels it and is answered `AcceptedCanceled` (L01.FR.26): only the new
 * request's train goes on. A `retrieveDateTime` in the future is announced with
 * `DownloadScheduled` right after the answer (L01.FR.13), and the train starts
 * then; a future `installDateTime` is announced with `InstallScheduled` after
 * `SignatureVerified` (L01.FR.16) and `Installing` follows at that time
 * (L01.FR.17). A past or absent time keeps the plain train. With the
 * `bumpVersion` param, Installed also sets the station's firmwareVersion
 * (see `deriveFirmwareVersion`), reported at the next BootNotification. `retries` / `retryInterval` are logged,
 * not exercised. A train is separate from the plain UpdateFirmware train.
 */
export function signedFirmwareBehavior(cp: ChargePoint): Behavior {
  return {
    api: 1,
    id: "default.signedFirmware",
    params: PARAMS,
    onCall: {
      SignedUpdateFirmware: {
        mode: "replace",
        handle: (request, ctx) => {
          const req = request as SignedUpdateFirmwareRequest;
          const check = checkFirmwareSigningCertificate(
            req.firmware.signingCertificate,
            cp.nowDate(),
            cp.certificateStore
              .listRootCertificates(["ManufacturerRootCertificate"])
              .map((root) => root.pem),
          );
          if (!check.ok) {
            cp.logger.warn(
              `SignedUpdateFirmware: InvalidCertificate (${check.problem}): ${check.detail}`,
              LogType.OCPP,
            );
            return {
              response: { status: "InvalidCertificate" },
              after: async () => {
                await cp
                  .sendSecurityEventNotification(
                    "InvalidFirmwareSigningCertificate",
                    check.detail,
                  )
                  .catch(() => undefined);
              },
            };
          }
          const retrieveDate = new Date(req.firmware.retrieveDateTime);
          if (Number.isNaN(retrieveDate.getTime())) {
            cp.logger.warn(
              `SignedUpdateFirmware: invalid retrieveDateTime '${req.firmware.retrieveDateTime}', starting immediately`,
              LogType.OCPP,
            );
          }
          cp.logger.info(
            `SignedUpdateFirmware received: requestId=${req.requestId}, location=${String(req.firmware.location)}, retrieveDateTime=${req.firmware.retrieveDateTime}` +
              (req.retries != null ? `, retries=${req.retries}` : "") +
              (req.retryInterval != null
                ? `, retryInterval=${req.retryInterval}s`
                : ""),
            LogType.OCPP,
          );

          const startsAt = Number.isNaN(retrieveDate.getTime())
            ? ctx.now()
            : retrieveDate.getTime();
          const installDate = new Date(
            req.firmware.installDateTime ?? Number.NaN,
          );
          const installAt = Number.isNaN(installDate.getTime())
            ? undefined
            : installDate.getTime();
          // L01.FR.26: a request while a train runs cancels it. Taking the
          // next run number is the cancellation: the old train notices at its
          // next step and sends nothing more.
          const cancelsRunning = ctx.state.inFlight === true;
          const run = Number(ctx.state.run ?? 0) + 1;
          ctx.state.run = run;
          if (cancelsRunning) {
            cp.logger.info(
              "SignedUpdateFirmware: cancelling the running update (L01.FR.26)",
              LogType.OCPP,
            );
          }
          return {
            response: {
              status: cancelsRunning ? "AcceptedCanceled" : "Accepted",
            },
            after: async () => {
              if (ctx.state.run !== run) return;
              ctx.state.inFlight = true;
              const watch = watchLinkLoss(cp, ctx.params);
              const reporter = statusReporter(
                cp,
                (status) =>
                  ctx.notify.signedFirmwareStatus(status, req.requestId),
                (status) =>
                  cp.engine.notifyStatus(
                    "signedFirmware",
                    status,
                    req.requestId,
                  ),
              );
              const stale = (): boolean => ctx.state.run !== run;
              const pass = async (): Promise<void> => {
                for (const step of [
                  "Downloading",
                  "Downloaded",
                  "SignatureVerified",
                  "Installing",
                  "Installed",
                ]) {
                  if (stale()) return;
                  if (
                    step === "Installing" &&
                    installAt !== undefined &&
                    installAt > ctx.now()
                  ) {
                    // L01.FR.16/17: a future installDateTime is announced
                    // once the signature is verified, and the install waits
                    // for it.
                    reporter.report("InstallScheduled");
                    await ctx.sleep(installAt - ctx.now());
                    if (stale()) return;
                  }
                  reporter.report(step);
                  if (step === "Installed" && ctx.params.bumpVersion === true) {
                    cp.setFirmwareVersion(
                      deriveFirmwareVersion(
                        req.firmware.location,
                        cp.bootPayload().firmwareVersion,
                      ),
                    );
                  }
                  if (step === "Installed") {
                    // L01.FR.33: right after Installed.
                    await cp
                      .sendSecurityEventNotification("FirmwareUpdated")
                      .catch(() => undefined);
                  }
                  await ctx.sleep(ctx.params.stepMs as number);
                  // After Installed the update is over: a loss restarts nothing.
                  if (step !== "Installed" && !stale()) watch.check();
                }
              };
              try {
                // L01.FR.13: a retrieveDateTime in the future is announced.
                if (startsAt > ctx.now()) {
                  reporter.report("DownloadScheduled");
                }
                await ctx.sleep(Math.max(0, startsAt - ctx.now()));
                // A loss before the download began is not a download lost.
                watch.clear();
                for (;;) {
                  try {
                    await pass();
                    return;
                  } catch (error) {
                    if (!(error instanceof RestartDownload)) throw error;
                    cp.logger.info(
                      "SignedUpdateFirmware: the connection was lost; the update starts again from the download",
                      LogType.OCPP,
                    );
                    await waitUntilBack(cp, ctx);
                    if (stale()) return;
                    watch.clear();
                  }
                }
              } finally {
                watch.stop();
                reporter.finish(!ctx.stopping && !stale());
                if (ctx.state.run === run) ctx.state.inFlight = false;
              }
            },
          };
        },
      },
    },
  };
}
