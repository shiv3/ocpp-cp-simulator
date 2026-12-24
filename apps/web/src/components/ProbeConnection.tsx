import { useTranslation } from "react-i18next";
import React, { useEffect, useState } from "react";
import { Plug } from "lucide-react";

import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/connectionProbe";
import { isSoapVersion } from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import { Button } from "@/components/ui/button";
import type { ChargePointConfig } from "./chargePointConfig";
import { ERROR_CLASS, HINT_CLASS, Section } from "./ChargePointConfigFormParts";
import { probeInputKey } from "./probeConnectionParams";

type ProbeState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; result: ConnectionProbeResult }
  | { phase: "failed"; message: string };

/**
 * "Test connection" of the Add / Edit form (#1132): asks the daemon (`cp.probe`)
 * whether a station with the form's connection settings would get in, without
 * creating one, and shows the stage and verdict it classified. Remote mode
 * only: the browser runs no probe of its own, so Local mode shows the button
 * disabled with the reason. The verdict is dropped when a connection field
 * changes. Only the daemon's redacted message is shown, never the form's
 * secrets.
 */
export const ProbeConnection: React.FC<{
  mode: "local" | "remote";
  config: ChargePointConfig;
  /** Runs the probe; absent when the service has none (Local mode). */
  onProbe?: (config: ChargePointConfig) => Promise<ConnectionProbeResult>;
}> = ({ mode, config, onProbe }) => {
  const { t } = useTranslation();
  const [state, setState] = useState<ProbeState>({ phase: "idle" });
  const inputKey = probeInputKey(config);
  useEffect(() => {
    setState({ phase: "idle" });
  }, [inputKey]);

  const soap = isSoapVersion(config.ocppVersion);
  const reason =
    mode !== "remote" || !onProbe
      ? t("settings.probe.localOnly")
      : soap
        ? t("settings.probe.soapUnsupported")
        : !config.cpId.trim() || !config.wsURL.trim()
          ? t("settings.probe.needUrl")
          : null;

  const run = async () => {
    if (!onProbe || reason) return;
    setState({ phase: "running" });
    try {
      setState({ phase: "done", result: await onProbe(config) });
    } catch (err) {
      setState({
        phase: "failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <Section title={t("settings.probe.title")}>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={reason !== null || state.phase === "running"}
          onClick={() => void run()}
        >
          <Plug className="h-4 w-4" />
          {state.phase === "running"
            ? t("settings.probe.running")
            : t("settings.probe.button")}
        </Button>
        <span className={HINT_CLASS}>{reason ?? t("settings.probe.help")}</span>
      </div>
      <div aria-live="polite">
        {state.phase === "failed" && (
          <p role="alert" className={ERROR_CLASS}>
            {t("settings.probe.error", { message: state.message })}
          </p>
        )}
        {state.phase === "done" && <ProbeVerdict result={state.result} />}
      </div>
    </Section>
  );
};

const ProbeVerdict: React.FC<{ result: ConnectionProbeResult }> = ({
  result,
}) => {
  const { t } = useTranslation();
  return (
    <div
      data-testid="probe-verdict"
      className={
        result.ok ? "mt-2 text-sm text-cx-fg" : "mt-2 text-sm text-cx-rose"
      }
    >
      <p className="font-semibold">
        {result.ok ? t("settings.probe.ok") : t("settings.probe.refused")}
        {" · "}
        {t("settings.probe.stageLabel")}:{" "}
        {t(`settings.probe.stage.${result.stage}`)}
        {" · "}
        <code>{result.code}</code>
        {result.httpStatus !== undefined && <> · HTTP {result.httpStatus}</>}
      </p>
      <p>{result.message}</p>
      {result.hint && <p className={HINT_CLASS}>{result.hint}</p>}
      {result.warnings.length > 0 && (
        <ul className={`${HINT_CLASS} list-disc pl-4`}>
          {result.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
