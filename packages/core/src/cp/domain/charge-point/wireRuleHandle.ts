// The station's door to its wire rules: bound once the OCPP-J socket exists,
// refused with a plain message on a SOAP station. A scenario arms rules under
// its own owner key and takes them out again when it ends.
import type { WireFault, WireFaults } from "./wireFaults";

export class WireRuleHandle {
  private target: WireFaults | null = null;

  bind(target: WireFaults | null): void {
    this.target = target;
  }

  /** True when the station can take rules (OCPP-J). */
  get available(): boolean {
    return this.target !== null;
  }

  /** Rules in force, those the station was made with included. */
  get armedCount(): number {
    return this.target?.armedCount ?? 0;
  }

  arm(owner: string, rules: readonly WireFault[]): void {
    this.need().arm(owner, rules);
  }

  disarm(owner: string): number {
    return this.target?.disarm(owner) ?? 0;
  }

  release(id?: string): number {
    return this.target?.release(id) ?? 0;
  }

  private need(): WireFaults {
    if (this.target === null) {
      throw new Error(
        "wire rules act on the OCPP-J connection; this station is SOAP",
      );
    }
    return this.target;
  }
}
