import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  GetConfigurationRequest as GetConfigurationRequestV16,
  GetConfigurationResponse as GetConfigurationResponseV16,
} from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { ConfigurationStore } from "../../../../domain/charge-point/ConfigurationStore";
import type {
  ConfigurationValue,
  StringConfigurationValue,
  BooleanConfigurationValue,
  IntegerConfigurationValue,
  ArrayConfigurationValue,
} from "../../../../domain/charge-point/Configuration";
import type { OcppConfigurationKey } from "../../../../domain/types/OcppTypes";
import { LogType } from "../../../../shared/Logger";

export class GetConfigurationHandler implements CallHandler<
  GetConfigurationRequestV16,
  GetConfigurationResponseV16
> {
  handle(
    payload: GetConfigurationRequestV16,
    context: HandlerContext,
  ): GetConfigurationResponseV16 {
    context.logger.info(
      `GetConfiguration request: ${JSON.stringify(payload.key ?? "<all>")}`,
      LogType.CONFIGURATION,
    );

    const store = context.chargePoint.configuration;
    const { known, unknown } = store.readRedacted(payload.key ?? []);

    // Apply certificate quirk: hiddenConfigurationKeys. Filter out any
    // keys in the hidden list from the known results, and add them to
    // unknownKey (making them appear as if they don't exist).
    const quirks = context.chargePoint.certificateQuirks;
    let hiddenCount = 0;
    const configurationKey = this.mapConfiguration(
      known.filter((c) => {
        if (
          quirks.hiddenConfigurationKeys &&
          quirks.hiddenConfigurationKeys.includes(c.key.name)
        ) {
          hiddenCount++;
          unknown.push(c.key.name);
          return false;
        }
        return true;
      }),
      store,
    );

    // Log once per request if any keys were hidden
    if (hiddenCount > 0) {
      context.logger.info(
        `GetConfiguration: hid ${hiddenCount} key(s) (certificate quirk)`,
        LogType.CONFIGURATION,
      );
    }

    // §5.8 says unknownKey is optional; only include it when non-empty so
    // the response is the smallest legal payload.
    if (unknown.length === 0) {
      return { configurationKey };
    }
    return { configurationKey, unknownKey: unknown };
  }

  private mapConfiguration(
    config: ConfigurationValue[],
    store: ConfigurationStore,
  ): OcppConfigurationKey[] {
    return config.map((c) => ({
      key: c.key.name,
      // #924: read-only where the host cannot rename the station.
      readonly:
        c.key.readonly ||
        store.changeInterceptors.isReadOnlyOnThisHost(c.key.name),
      value: this.mapValue(c),
    }));
  }

  private mapValue(value: ConfigurationValue): string {
    switch (value.key.type) {
      case "string":
        return (value as StringConfigurationValue).value;
      case "boolean":
        return String((value as BooleanConfigurationValue).value);
      case "integer":
        return String((value as IntegerConfigurationValue).value);
      case "array":
        return (value as ArrayConfigurationValue).value.join(",");
    }
  }
}
