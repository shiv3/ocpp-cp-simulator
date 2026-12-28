#!/usr/bin/env bun
import { startRepl } from "./repl";
import { setRpcRatePerSec } from "./server/socketServer";
import { startJsonMode } from "./jsonMode";
import { routeLogsToStderr } from "./jsonLines";
import { resolveClientLocation } from "./clientLocation";
import { openSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/openSqliteDatabase";
import { isMainModule } from "./runtime";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import {
  setGlobalLogFormat,
  setLogLimits,
} from "@ocpp-cp-simulator/core/cp/shared/Logger";
import { setGlobalTraceWriter } from "./trace/globalTraceWriter";
import { loadTraceFeature } from "./trace/loadTraceFeature";
import { setProcessSteppedTime, setProcessTimeScale } from "./timeScale";
import { parseAnalyzeArgs } from "./analyze/parseAnalyzeArgs";
import { buildBehaviorFile, parseBehaviorArgs } from "./behavior/buildBehavior";
import { parseExportK6Args } from "./exportK6/parseExportK6Args";
import { runExportK6 } from "./exportK6/runExportK6";
import {
  initErrorReporting,
  installBehaviorRejectionGuard,
  reportFatalError,
} from "./errorReporting";
import {
  startServer,
  DEFAULT_HTTP_PORT,
  DEFAULT_PID_PATH,
} from "./server/startServer";
import { withStationValues } from "./cli/stationValues";
import { sendCommand, subscribeEvents, stopDaemon } from "./client";
import { installLogSink } from "./logSink";
import type { ClientLocation } from "./client";
import { loadBlueprintFiles } from "./server/blueprintFiles";
import { loadFleetTemplateFiles } from "./server/fleetTemplateFiles";
import type {
  Blueprint,
  FleetTemplate,
} from "@ocpp-cp-simulator/contracts/index";
import { parseArgs } from "./cli/parseArgs";
import { runCpProbeCommand } from "./cli/cpProbeCommand";
import { runCpSnapshotCommand } from "./cli/cpSnapshotCommand";
import { runSuiteCommand } from "./suite/suiteCommand";
import { setDefaultLogMaxRowsPerCp } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/LogRepository";
import { parseTraceCheckArgs } from "./traceCheck/parseTraceCheckArgs";
import { runTraceCheck } from "./traceCheck/runTraceCheck";
import { parseTraceReplayArgs } from "./traceReplay/parseTraceReplayArgs";
import {
  vehicleCatalogConfigOrExit,
  resolveCorsPolicy,
  buildBootstrap,
} from "./cli/serverOptions";
import {
  loadBehavesOrExit,
  createStandaloneChargePointRuntime,
} from "./cli/standaloneRuntime";

export { resolveBundledDist, type BundledDistLookup } from "./bundledDist";
export { parseArgs } from "./cli/parseArgs";
export { buildBootstrap } from "./cli/serverOptions";

async function main(): Promise<void> {
  // Opt-in (#794): a no-op without OCPP_SIM_ERROR_REPORTER. First, so every
  // mode reports.
  installBehaviorRejectionGuard(process);
  await initErrorReporting();

  // `analyze` is a subcommand, not a flag combination: it never bootstraps a
  // charge point, so it is dispatched before parseArgs() (which requires
  // --cp-id/--ws-url or a server mode) even sees argv. Its own small parser
  // lives in ./analyze/parseAnalyzeArgs so the flag edge cases are unit
  // testable without spawning a subprocess per case.
  if (process.argv[2] === "analyze") {
    const parsed = parseAnalyzeArgs(process.argv.slice(3));
    if (!parsed.ok) {
      process.stderr.write(`${parsed.message}\n`);
      process.exit(1);
    }
    const { runAnalyze } = await loadTraceFeature(
      "analyze",
      () => import("./analyze/runAnalyze"),
    );
    const code = await runAnalyze(parsed.args);
    process.exit(code);
  }

  // `export-k6`, like `analyze`, is a subcommand: it never bootstraps a
  // charge point, so it is dispatched before parseArgs().
  if (process.argv[2] === "export-k6") {
    const parsed = parseExportK6Args(process.argv.slice(3));
    if (!parsed.ok) {
      process.stderr.write(`${parsed.message}\n`);
      process.exit(1);
    }
    const code = await runExportK6(parsed.args);
    process.exit(code);
  }

  // `behavior build` is a subcommand like `export-k6`.
  if (process.argv[2] === "behavior") {
    const parsed = parseBehaviorArgs(process.argv.slice(3));
    if (!parsed.ok) {
      process.stderr.write(`${parsed.message}\n`);
      process.exit(1);
    }
    const result = await buildBehaviorFile(parsed.file, parsed.out);
    if (!result.ok) {
      process.stderr.write(
        `Error: cannot build ${parsed.file}:\n  ${result.problems.join("\n  ")}\n`,
      );
      process.exit(1);
    }
    process.stdout.write(`${result.outFile}\n`);
    process.exit(0);
  }

  // `cp probe` (#1132), a subcommand like `export-k6`: one handshake, no
  // charge point, no server.
  if (process.argv[2] === "cp" && process.argv[3] === "probe") {
    process.exit(await runCpProbeCommand(process.argv.slice(4)));
  }

  // `cp snapshot export|import` (#1085): a client of a daemon with --state-db.
  if (process.argv[2] === "cp" && process.argv[3] === "snapshot") {
    process.exit(await runCpSnapshotCommand(process.argv.slice(4)));
  }

  // `trace check` (#1227), a subcommand like `cp probe`: reads a trace file
  // and checks its physical and protocol invariants; no charge point.
  if (process.argv[2] === "trace" && process.argv[3] === "check") {
    const parsed = parseTraceCheckArgs(process.argv.slice(4));
    if (!parsed.ok) {
      const help = parsed.message.startsWith("Usage:");
      (help ? process.stdout : process.stderr).write(`${parsed.message}\n`);
      process.exit(help ? 0 : 2);
    }
    process.exit(runTraceCheck(parsed.args));
  }

  // `trace replay` (#1618): plays the station side of a recorded trace
  // against a live CSMS; no charge point engine.
  if (process.argv[2] === "trace" && process.argv[3] === "replay") {
    const parsed = parseTraceReplayArgs(process.argv.slice(4));
    if (!parsed.ok) {
      const help = parsed.message.startsWith("Usage:");
      (help ? process.stdout : process.stderr).write(`${parsed.message}\n`);
      process.exit(help ? 0 : 2);
    }
    const { runTraceReplay } = await import("./traceReplay/runTraceReplay");
    process.exit(await runTraceReplay(parsed.args));
  }

  // `trace to-scenario` (#1618): a recorded session as a scenario file.
  if (process.argv[2] === "trace" && process.argv[3] === "to-scenario") {
    const { parseTraceToScenarioArgs } =
      await import("./traceToScenario/parseTraceToScenarioArgs");
    const { runTraceToScenario } =
      await import("./traceToScenario/runTraceToScenario");
    const parsed = parseTraceToScenarioArgs(process.argv.slice(4));
    if (!parsed.ok) {
      const help = parsed.message.startsWith("Usage:");
      (help ? process.stdout : process.stderr).write(`${parsed.message}\n`);
      process.exit(help ? 0 : 2);
    }
    process.exit(runTraceToScenario(parsed.args));
  }

  // `vehicle import` (#458): one catalog vehicle to a profile file, offline
  // or fetched; no charge point, no server.
  if (process.argv[2] === "vehicle") {
    const { parseVehicleImportArgs, runVehicleImport } =
      await import("./vehicleImport/vehicleImportCommand");
    const parsed = parseVehicleImportArgs(process.argv.slice(3));
    if (!parsed.ok) {
      process.stderr.write(`${parsed.message}\n`);
      process.exit(1);
    }
    process.exit(await runVehicleImport(parsed.args));
  }

  // `blueprint import-oecs` (#331): one OECS charger model to a blueprint
  // file; no charge point, no server, no network.
  if (process.argv[2] === "blueprint") {
    const { parseOecsImportArgs, runOecsImport } =
      await import("./blueprintImport/oecsImportCommand");
    const parsed = parseOecsImportArgs(process.argv.slice(3));
    if (!parsed.ok) {
      process.stderr.write(`${parsed.message}\n`);
      process.exit(1);
    }
    process.exit(runOecsImport(parsed.args));
  }

  // `suite run` (#1164): the bundled templates against one CSMS, one outcome
  // per template, exit 0 / 1 / 2.
  if (process.argv[2] === "suite") {
    process.exit(await runSuiteCommand(process.argv.slice(3)));
  }

  const options = parseArgs(process.argv);
  // Apply log format BEFORE constructing any service / charge point so
  // every line that follows respects it — including "[server] xxx" setup
  // chatter via serverLog.
  setGlobalLogFormat(options.logFormat);
  // --json --log-to-stderr: stdout carries only JSON Lines (#1088).
  if (options.jsonMode && options.logToStderr) routeLogsToStderr();
  // --log-level / --log-file (#621). Wraps the console only when asked for.
  try {
    installLogSink({
      level: options.logLevel ?? undefined,
      file: options.logFile
        ? {
            file: options.logFile,
            maxBytes: options.logMaxBytes ?? undefined,
            daily: options.logRotateDaily,
            keep: options.logKeep,
          }
        : undefined,
    });
  } catch (err) {
    process.stderr.write(
      `Error: cannot write log file: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  }

  // --time-scale: set before any charge point is built; each one reads the
  // process clock in its constructor.
  // --time-origin: the instant that clock starts at (default: the wall time).
  if (options.timeMode === "stepped") {
    if (options.timeScale !== undefined) {
      process.stderr.write(
        "Error: --time-mode stepped cannot be combined with --time-scale: the clock moves only on clock.advance\n",
      );
      process.exit(1);
    }
    if (
      !options.daemon &&
      options.httpPort == null &&
      options.webConsolePort == null
    ) {
      process.stderr.write(
        "Error: --time-mode stepped needs the control plane to move the clock: use it with --daemon (or an HTTP/web console port)\n",
      );
      process.exit(1);
    }
    setProcessSteppedTime(options.timeOrigin);
  } else if (
    options.timeScale !== undefined ||
    options.timeOrigin !== undefined
  ) {
    setProcessTimeScale(options.timeScale ?? 1, options.timeOrigin);
  }

  // --trace-output (#188): construct the global TraceWriter before any CP is
  // built (CLIChargePointService.attach()es to it in its constructor, so
  // every mode's CP -- standalone, daemon create/restore/update -- picks it
  // up uniformly). A bad path (missing parent dir, no permission) must fail
  // loudly at startup rather than silently losing every trace record.
  if (options.traceOutput) {
    try {
      const { TraceWriter } = await loadTraceFeature(
        "--trace-output",
        () => import("./trace/TraceWriter"),
      );
      const traceWriter = new TraceWriter(options.traceOutput);
      setGlobalTraceWriter(traceWriter);
    } catch (err) {
      process.stderr.write(
        `Error: cannot write trace output: ${
          err instanceof Error ? err.message : String(err)
        }\n`,
      );
      process.exit(1);
    }
  }

  // Client modes (--send/--stop/--events) target a running daemon. Resolve the
  // canonical --http-url / --http-basic-auth-* flags, but keep honoring the
  // server-side --http-host/--http-port and outgoing-WS --basic-auth-* flags
  // with a deprecation warning for backward compatibility.
  const isClientMode = options.stop || options.send !== null || options.events;
  let clientLoc: ClientLocation = {
    httpUrl: options.httpUrl ?? `http://127.0.0.1:${DEFAULT_HTTP_PORT}`,
    basicAuth: options.httpBasicAuth,
  };
  if (isClientMode) {
    const resolved = resolveClientLocation(options);
    clientLoc = resolved.location;
    for (const w of resolved.warnings) {
      process.stderr.write(`Warning: ${w}\n`);
    }
  }

  if (options.stop) {
    await stopDaemon(clientLoc);
    return;
  }

  if (options.send !== null) {
    if (!options.cpId) {
      process.stderr.write("Error: --cp-id is required for --send\n");
      process.exit(1);
    }
    let payload = options.send;
    if (options.stationValuesFile !== null) {
      try {
        payload = withStationValues(payload, options.stationValuesFile);
      } catch (err) {
        process.stderr.write(
          `Error: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exit(1);
      }
    }
    await sendCommand(clientLoc, options.cpId, payload);
    return;
  }

  if (options.events) {
    await subscribeEvents(clientLoc, options.allEvents ? null : options.cpId);
    return;
  }

  if (options.rpcRatePerSec !== undefined) {
    setRpcRatePerSec(options.rpcRatePerSec);
  }
  setLogLimits(options.logLimits);
  // Retention of persisted log rows per charge point; unset keeps 10,000.
  if (options.logDbMaxRowsPerCp !== undefined) {
    setDefaultLogMaxRowsPerCp(options.logDbMaxRowsPerCp);
  }

  const isServerMode =
    options.daemon ||
    options.httpPort != null ||
    options.webConsolePort != null;

  if (isServerMode) {
    const behaviors = await loadBehavesOrExit(
      options.behaviorFiles,
      options.useBehaviors,
    );
    let fleetTemplates: FleetTemplate[] = [];
    let blueprints: Blueprint[] = [];
    try {
      blueprints = loadBlueprintFiles(options.blueprintFiles);
      fleetTemplates = loadFleetTemplateFiles(options.fleetTemplateFiles);
    } catch (err) {
      process.stderr.write(
        `Error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(1);
    }
    await startServer({
      blueprints,
      fleetTemplates,
      behaviors,
      watchBehaviors: options.watchBehaviors,
      allowBehaviorReload: options.allowBehaviorReload,
      eventSeq: options.eventSeq,
      allowBehaviorCode: options.allowBehaviorCode,
      httpPort: options.httpPort,
      httpHost: options.httpHost,
      pidPath: options.daemon ? DEFAULT_PID_PATH : null,
      bootstrap: buildBootstrap(options),
      bootstrapCount: options.cpCount,
      bootstrapIdPattern: options.cpIdPattern ?? undefined,
      bootstrapPacing: options.bootstrapPacing,
      soapCallbackUrlExplicit: options.soapCallbackUrlExplicit,
      soapPublicBaseUrl: options.soapPublicBaseUrl,
      soapPath: options.soapPath,
      soapTunnel: options.soapTunnel,
      metrics: options.metrics,
      metricsNoAuth: options.metricsNoAuth,
      watch: options.watch,
      autoConnect: !!options.cpId,
      startupScenario: options.cpId
        ? {
            scenario: options.scenario,
            scenarioTemplate: options.scenarioTemplate,
            scenarioTemplateFile: options.scenarioTemplateFile,
            scenarioConnector: options.scenarioConnector,
          }
        : null,
      cors: resolveCorsPolicy(options),
      access: {
        allowedHosts: options.allowedHosts,
        trustedProxies: options.trustedProxies,
        requireTls: options.requireTls,
        rateLimitPerIp: options.rateLimitPerIp,
        rateLimitMaxIps: options.rateLimitMaxIps,
      },
      shutdownStopTransactions: options.shutdownStopTransactions
        ? { waitMs: options.shutdownWaitMs }
        : undefined,
      shutdownWaitMs: options.shutdownWaitMs,
      connectRestored: options.connectRestored,
      cpBulkWaitMs: options.cpBulkWaitMs,
      staticDir: options.serveStatic,
      webConsolePort: options.webConsolePort,
      stateDb: options.stateDb,
      healthPath: options.healthPath,
      webConsoleBasicAuth: options.webConsoleBasicAuth,
      insecureTlsKeyPerms: options.insecureTlsKeyPerms,
      vehicleCatalog: vehicleCatalogConfigOrExit(options),
    });
    return;
  }

  // REPL / JSON mode: still honour --state-db so single-CP sessions can
  // persist ChangeConfiguration overrides and queued transaction messages
  // across reruns the same way the daemon does.
  let replDatabase: Database | null = null;
  if (options.stateDb) {
    replDatabase = await openSqliteDatabase(options.stateDb);
  }
  const behaviors = await loadBehavesOrExit(
    options.behaviorFiles,
    options.useBehaviors,
  );
  if (options.watchBehaviors) behaviors.watch();
  const service = createStandaloneChargePointRuntime(
    options,
    replDatabase,
    behaviors,
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    service.cleanup();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  if (!options.jsonMode) {
    process.stdout.write(
      `OCPP CP Simulator CLI - ${options.cpId} (${options.connectors} connector(s))\n`,
    );
    process.stdout.write(`Target: ${options.wsUrl}\n`);
    process.stdout.write('Type "help" for available commands.\n\n');
  }

  if (options.jsonMode) {
    await startJsonMode(service);
  } else {
    await startRepl(service);
  }
}

if (isMainModule(import.meta)) {
  main().catch(async (err) => {
    process.stderr.write(
      `Fatal: ${err instanceof Error ? err.message : err}\n`,
    );
    await reportFatalError(err);
    process.exit(1);
  });
}
