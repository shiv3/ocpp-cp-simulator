// Split out of OCPPWebSocket (#877): reaches the socket only through `host`.
import {
  encodeCall,
  encodeCallError,
  encodeCallResult,
  encodeExpertCallError,
  isVersionErrorCode,
  wireVersionOf,
  type EncodedFrame,
} from "../codec/ocppWire";
import { LogType } from "../../../shared/Logger";
import { type GenerationToken, type Settlement } from "../network-sim";
import { type OcppMessageErrorPayload } from "../OCPPWebSocket";
import type { OcppWebSocketHost } from "./socketHost";

export class FrameSender {
  constructor(private readonly host: OcppWebSocketHost) {}

  /**
   * The text of a nominal frame, encoded by the SDK (open-ocpp-stack/ocpp-ts#34),
   * or null when the SDK refused it: the refusal is logged and nothing is sent.
   */
  private textOf(frame: EncodedFrame): string | null {
    if (frame.ok) return frame.raw;
    this.host.logger.error(
      `Frame not sent: ${frame.message} (${frame.reason})`,
      LogType.WEBSOCKET,
    );
    return null;
  }

  /**
   * The gates of a reply (sendResult, sendError, sendRaw): a stale generation
   * or a closed socket settles `socket_closed` and sends nothing.
   */
  private replyGateClosed(
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): boolean {
    const stale = gen.gen !== this.host.currentGeneration.gen;
    if (!stale && this.host.isConnected()) return false;
    onSettled?.({
      outcome: "socket_closed",
      closeCause:
        (stale ? gen.closeCause : this.host.currentGeneration.closeCause) ??
        "network",
    });
    return true;
  }

  /**
   * Writes a reply: a refused one (null) settles `write_failed`, one the
   * pipeline does not take settles `queue_overflow`.
   */
  private writeReply(
    message: string | null,
    onSettled?: (s: Settlement) => void,
  ): void {
    if (message === null) {
      onSettled?.({ outcome: "write_failed" });
      return;
    }
    const accepted = this.host.controller.sendUpstream(message, onSettled);
    if (!accepted && onSettled) {
      try {
        onSettled({ outcome: "queue_overflow" });
      } catch {
        // Custody callback exception isolation
      }
    }
  }

  public sendAction(
    messageId: string,
    action: string,
    payload: unknown,
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): boolean {
    // Stale generation check
    if (gen.gen !== this.host.currentGeneration.gen) {
      // Stale generation: sendAction returns false, onSettled does NOT fire
      return false;
    }

    // Socket-open gate: spec section 2.5 requires send-false when socket is not open
    if (!this.host.isConnected()) {
      return false;
    }

    const raw = this.textOf(
      encodeCall(this.host.ocppVersion, messageId, action, payload),
    );
    // A refused CALL never went out: send-false, as for a closed socket.
    if (raw === null) return false;
    return this.host.controller.sendUpstream(raw, onSettled);
  }

  public sendResult(
    messageId: string,
    payload: unknown,
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): void {
    if (this.replyGateClosed(gen, onSettled)) return;
    this.writeReply(
      this.textOf(encodeCallResult(this.host.ocppVersion, messageId, payload)),
      onSettled,
    );
  }

  public sendError(
    messageId: string,
    payload: OcppMessageErrorPayload,
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): void {
    if (this.replyGateClosed(gen, onSettled)) return;
    this.writeReply(
      this.textOf(
        encodeCallError(
          this.host.ocppVersion,
          messageId,
          payload.errorCode,
          payload.errorDescription,
          payload.errorDetails,
        ),
      ),
      onSettled,
    );
  }

  /**
   * The expert CALLERROR: one a user chose (a scenario, a behavior, an inbound
   * policy or override), written as given by the simulator's own encoder,
   * through the same gates and settlement as `sendError`. A code the version
   * does not define is sent, on purpose (negative tests), and logged, so a
   * misspelt one shows.
   */
  public sendExpertError(
    messageId: string,
    payload: OcppMessageErrorPayload,
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): void {
    if (this.replyGateClosed(gen, onSettled)) return;
    const { ocppVersion } = this.host;
    if (!isVersionErrorCode(ocppVersion, payload.errorCode)) {
      this.host.logger.warn(
        `CALLERROR code ${payload.errorCode} is not defined by OCPP ${wireVersionOf(ocppVersion)}: sent as given`,
        LogType.WEBSOCKET,
      );
    }
    this.writeReply(
      encodeExpertCallError(
        messageId,
        payload.errorCode,
        payload.errorDescription,
        payload.errorDetails,
      ),
      onSettled,
    );
  }

  /**
   * #393: an expert raw text frame, written as given. Shares the network-sim
   * pipeline, the `Sent:` log line and settlement with normal traffic; the
   * same generation and socket-open gates as `sendResult`.
   */
  public sendRaw(
    raw: string,
    gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): void {
    if (this.replyGateClosed(gen, onSettled)) return;
    this.writeReply(raw, onSettled);
  }
}
