import type { ConfigurationValue } from "./Configuration";

/**
 * The definitions a {@link ConfigurationStore} holds. A key defined for the
 * first time (a feature a station enables defines its keys after the store is
 * built) goes through `admit`, which may refuse it (the station is declared
 * not to have the key) or change it (the seed's rules for the key). A key that
 * is already defined is replaced as is: its access flag or value moved.
 */
export class KeyDefinitions extends Map<string, ConfigurationValue> {
  constructor(
    private readonly admitter: () => {
      admit(value: ConfigurationValue): ConfigurationValue | null;
    },
  ) {
    super();
  }

  override set(name: string, value: ConfigurationValue): this {
    if (this.has(name)) return super.set(name, value);
    const admitted = this.admitter().admit(value);
    return admitted === null ? this : super.set(name, admitted);
  }
}
