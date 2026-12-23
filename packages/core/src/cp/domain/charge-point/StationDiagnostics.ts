import type { ChargePointDeps } from "./ChargePointDeps";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { DiagnosticsSources } from "./DiagnosticsSources";
import type { FileUploader } from "./FileUploader";
import { SecurityLog } from "../security/SecurityLog";
import {
  SCENARIO_CONFIG_KEYS,
  scenarioConfigValues,
  summarizeScenarios,
} from "./scenarioReadModel";

/**
 * What a charge point uploads diagnostics with and reads them from: the
 * GetDiagnostics and GetLog uploaders (#575, #926) and the sources the host
 * attached for the diagnostic snapshot and the scenario introspection (#925,
 * #927). Kept out of `ChargePoint` (#877), which exposes it as `diagnostics`.
 */
export class StationDiagnostics {
  /** Uploads the GetDiagnostics file (#575: injected through deps). */
  readonly fileUploader: FileUploader;
  /** Uploads the GetLog file when `RealLogUpload` is on (#926). */
  readonly logUploader: FileUploader;
  /** The security log (A04.FR.04), uploaded by GetLog SecurityLog. */
  readonly securityLog = new SecurityLog();
  private _sources: DiagnosticsSources = {};

  constructor(
    deps: Pick<ChargePointDeps, "fileUploader" | "logUploader">,
    private readonly configuration: () => ConfigurationStore,
  ) {
    this.fileUploader = deps.fileUploader;
    this.logUploader = deps.logUploader ?? deps.fileUploader;
  }

  /** What the host attached (#925, #927); `{}` until it does. */
  get sources(): DiagnosticsSources {
    return this._sources;
  }

  setSources(sources: DiagnosticsSources): void {
    this._sources = sources;
    if (sources.scenarios) this.wireScenarioIntrospection();
  }

  /**
   * #927: publish the read-only scenario read model as live configuration
   * keys (1.6 `GetConfiguration`, 2.x `SimulatorCtrlr` variables). Only a
   * station with a scenario runtime has them; the values are asked of the
   * read model on every read, so they never go stale.
   */
  private wireScenarioIntrospection(): void {
    const configuration = this.configuration();
    for (const key of SCENARIO_CONFIG_KEYS) {
      if (configuration.get(key)) continue;
      configuration.defineLiveKey(
        key,
        () =>
          scenarioConfigValues(summarizeScenarios(this._sources.scenarios))[
            key
          ],
      );
    }
  }
}
