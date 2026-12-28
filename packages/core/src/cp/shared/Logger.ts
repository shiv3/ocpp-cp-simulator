/** Where `Logger.log` writes its console line. A host that must not print per
 *  line (a k6 load test: every console call is a log line on stdout) swaps it. */
type ConsoleSink = Pick<Console, "debug" | "info" | "warn" | "error" | "log">;
let consoleSink: ConsoleSink = console;
export function setLoggerConsole(sink: ConsoleSink): void {
  consoleSink = sink;
}

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

export enum LogType {
  WEBSOCKET = "WebSocket",
  OCPP = "OCPP",
  TRANSACTION = "Transaction",
  HEARTBEAT = "Heartbeat",
  METER_VALUE = "MeterValue",
  STATUS = "Status",
  CONFIGURATION = "Configuration",
  DIAGNOSTICS = "Diagnostics",
  SCENARIO = "Scenario",
  GENERAL = "General",
  SYSTEM = "System",
  NETWORK_SIM = "NetworkSim",
}

export interface LogEntry {
  timestamp: Date;
  level: LogLevel;
  type: LogType;
  message: string;
}

export interface LogFilter {
  level?: LogLevel;
  types?: LogType[];
  startTime?: Date;
  endTime?: Date;
}

import { EventEmitter2 } from "eventemitter2";
import { realClock, type SimClock } from "./clock";
import { EventAudience } from "./eventAudience";
import { redactSensitiveText } from "./redaction";
import { LogBudget, LogStore, type LogStoreInfo } from "./LogStore";

/** Most lines kept in memory; `0` is no limit. */
export interface LogLimits {
  readonly perStation: number;
  /** All stations of the process together. */
  readonly total: number;
}

/** What a daemon keeps unless it is told otherwise. */
export const DEFAULT_LOG_LIMITS: LogLimits = {
  perStation: 10_000,
  total: 1_000_000,
};

let stationLimit = Number.POSITIVE_INFINITY;
let budget: LogBudget | null = null;

/**
 * The limits of every {@link Logger} made from now on. A host that runs for
 * long sets them once at its start; without them nothing is dropped.
 */
export function setLogLimits(limits: LogLimits): void {
  stationLimit = limits.perStation || Number.POSITIVE_INFINITY;
  budget = limits.total ? new LogBudget(limits.total) : null;
}

/** Output format for the console line that {@link Logger} writes for
 *  every entry. `plain` is the legacy
 *  `[timestamp] [LEVEL] [TYPE] message` shape; `json` emits one JSON
 *  object per line so daemon stdout can be piped into structured
 *  log collectors (Loki, jq, etc.). Set once at process start via
 *  {@link setGlobalLogFormat}; later writes pick up the new format
 *  immediately. */
export type LogFormat = "plain" | "json";

let globalLogFormat: LogFormat = "plain";
let globalCpId: string | null = null;

export function setGlobalLogFormat(format: LogFormat): void {
  globalLogFormat = format;
}

export function getGlobalLogFormat(): LogFormat {
  return globalLogFormat;
}

/** When set, the JSON line includes a `"cpId"` field. Browser-side
 *  Loggers leave this null; the daemon sets it from the CLI bootstrap
 *  or per-CP at construction. */
export function setGlobalLoggerCpId(cpId: string | null): void {
  globalCpId = cpId;
}

const eventNames = new Map<LogType, string[][]>();

/** The events of a line, in the order they are emitted: `log.OCPP.INFO`,
 *  `log.OCPP`, `log.*.INFO`, `log`. */
function eventsOf(type: LogType, level: LogLevel): readonly string[] {
  let ofType = eventNames.get(type);
  if (!ofType) eventNames.set(type, (ofType = []));
  const name = LogLevel[level];
  return (ofType[level] ??= [
    `log.${type}.${name}`,
    `log.${type}`,
    `log.*.${name}`,
    "log",
  ]);
}

export class Logger {
  private level: LogLevel;
  private readonly store = new LogStore(budget);
  private enabledTypes: Set<LogType> = new Set(Object.values(LogType));
  private emitter: EventEmitter2;
  private readonly audience: EventAudience;
  /** Per-instance override for the cpId rendered into JSON output.
   *  Falls back to {@link setGlobalLoggerCpId} when null. */
  private cpId: string | null = null;

  /** Where a line takes its time from; the platform clock unless a station
   *  gave its own. */
  private clock: Pick<SimClock, "now"> = realClock;

  // Keep for backward compatibility
  public _loggingCallback: ((entry: LogEntry) => void) | null = null;

  set loggingCallback(callback: ((entry: LogEntry) => void) | null) {
    // Remove old callback
    if (this._loggingCallback) {
      this.emitter.off("log", this._loggingCallback);
    }

    this._loggingCallback = callback;

    // Register new callback
    if (callback) {
      this.emitter.on("log", callback);
    }
    this.audience.changed();
  }

  constructor(level: LogLevel = LogLevel.DEBUG, cpId: string | null = null) {
    this.level = level;
    this.cpId = cpId;
    this.emitter = new EventEmitter2({
      wildcard: true,
      delimiter: ".",
      maxListeners: 50,
    });
    this.audience = new EventAudience(this.emitter);
    this.store.setLimit(stationLimit);
  }

  /** Lines are stamped with this clock's time, like the station's frames. */
  setClock(clock: Pick<SimClock, "now">): void {
    this.clock = clock;
  }

  setCpId(cpId: string | null): void {
    this.cpId = cpId;
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  /**
   * Bound the in-memory entry list to the newest `max` entries; `0` keeps
   * none (console line and `log` events still fire). Without it the limit of
   * {@link setLogLimits} holds.
   */
  setMaxEntries(max: number): void {
    this.store.setLimit(max);
  }

  /** How many lines are kept, and what is missing before them. */
  storeInfo(): LogStoreInfo {
    return this.store.info();
  }

  /** The line written first of those kept. */
  oldestEntry(): LogEntry | undefined {
    return this.store.oldest();
  }

  /** The station is gone: its lines no longer count among those of the
   *  process. */
  release(): void {
    this.store.leaveBudget();
  }

  /**
   * Enable specific log types
   */
  enableTypes(...types: LogType[]): void {
    types.forEach((type) => this.enabledTypes.add(type));
  }

  /**
   * Disable specific log types
   */
  disableTypes(...types: LogType[]): void {
    types.forEach((type) => this.enabledTypes.delete(type));
  }

  /**
   * Enable only specific log types (disable all others)
   */
  setEnabledTypes(...types: LogType[]): void {
    this.enabledTypes.clear();
    types.forEach((type) => this.enabledTypes.add(type));
  }

  /**
   * Check if a log type is enabled
   */
  isTypeEnabled(type: LogType): boolean {
    return this.enabledTypes.has(type);
  }

  debug(message: string, type: LogType = LogType.GENERAL): void {
    this.log(message, LogLevel.DEBUG, type);
  }

  info(message: string, type: LogType = LogType.GENERAL): void {
    this.log(message, LogLevel.INFO, type);
  }

  warn(message: string, type: LogType = LogType.GENERAL): void {
    this.log(message, LogLevel.WARN, type);
  }

  error(message: string, type: LogType = LogType.GENERAL): void {
    this.log(message, LogLevel.ERROR, type);
  }

  log(
    message: string,
    level: LogLevel = LogLevel.DEBUG,
    type: LogType = LogType.GENERAL,
  ): void {
    // Check if log level and type are enabled
    if (level < this.level || !this.enabledTypes.has(type)) {
      return;
    }

    const timestamp = new Date(this.clock.now());
    const safeMessage = redactSensitiveText(message);
    const logEntry: LogEntry = {
      timestamp,
      level,
      type,
      message: safeMessage,
    };

    const formattedMessage = this.formatLogEntry(
      logEntry,
      this.clock !== realClock,
    );

    // Console output based on level
    switch (level) {
      case LogLevel.DEBUG:
        consoleSink.debug(formattedMessage);
        break;
      case LogLevel.INFO:
        consoleSink.info(formattedMessage);
        break;
      case LogLevel.WARN:
        consoleSink.warn(formattedMessage);
        break;
      case LogLevel.ERROR:
        consoleSink.error(formattedMessage);
        break;
      default:
        consoleSink.log(formattedMessage);
        break;
    }

    this.store.add(logEntry);

    for (const event of eventsOf(type, level)) {
      if (this.audience.hears(event)) this.emitter.emit(event, logEntry);
    }

    // Backward compatibility (this call is no longer needed, but just in case)
    if (
      this._loggingCallback &&
      !this.audience.of("log").includes(this._loggingCallback)
    ) {
      this._loggingCallback(logEntry);
    }
  }

  /**
   * Format a log entry as a string. `simulated` marks it as carrying simulated
   * time: the console and `--log-file` mix it with the daemon's own lines,
   * which carry the wall clock's.
   */
  private formatLogEntry(entry: LogEntry, simulated = false): string {
    const timestamp = entry.timestamp.toISOString();
    const level = LogLevel[entry.level];
    const type = entry.type;
    if (globalLogFormat === "json") {
      const cpId = this.cpId ?? globalCpId;
      // Use the same shape as the on-disk `logs` table and the browser
      // download so all three sources of log data line up byte-for-byte
      // (modulo field order). `cpId` is omitted when neither per-instance
      // nor global override has been set, keeping browser-only loggers
      // free of misleading null fields.
      const obj: Record<string, unknown> = {
        timestamp,
        level,
        type,
        message: entry.message,
      };
      if (cpId) obj.cpId = cpId;
      if (simulated) obj.clock = "simulated";
      return JSON.stringify(obj);
    }
    return `[${timestamp}${simulated ? " sim" : ""}] [${level}] [${type}] ${entry.message}`;
  }

  /**
   * Get all log entries
   */
  getLogEntries(): LogEntry[] {
    return this.store.all();
  }

  /**
   * Get filtered log entries
   */
  getFilteredLogs(filter: LogFilter): LogEntry[] {
    return this.store.all().filter((entry) => {
      // Filter by level
      if (filter.level !== undefined && entry.level < filter.level) {
        return false;
      }

      // Filter by types
      if (filter.types && !filter.types.includes(entry.type)) {
        return false;
      }

      // Filter by time range
      if (filter.startTime && entry.timestamp < filter.startTime) {
        return false;
      }
      if (filter.endTime && entry.timestamp > filter.endTime) {
        return false;
      }

      return true;
    });
  }

  /**
   * Get logs as formatted strings
   * @deprecated Use getLogEntries() for structured data
   */
  getLogs(): string[] {
    return this.store.all().map((entry) => this.formatLogEntry(entry));
  }

  /**
   * Get logs as formatted strings with filtering
   */
  getLogsAsStrings(filter?: LogFilter): string[] {
    const entries = filter ? this.getFilteredLogs(filter) : this.store.all();
    return entries.map((entry) => this.formatLogEntry(entry));
  }

  clearLogs(): void {
    this.store.clear();
  }

  getLogString(filter?: LogFilter): string {
    return this.getLogsAsStrings(filter).join("\n");
  }

  /**
   * Get statistics about logs
   */
  getStats(): {
    total: number;
    byLevel: Record<string, number>;
    byType: Record<string, number>;
  } {
    const stats = {
      total: this.store.size,
      byLevel: {} as Record<string, number>,
      byType: {} as Record<string, number>,
    };

    this.store.all().forEach((entry) => {
      const levelName = LogLevel[entry.level];
      const typeName = entry.type;

      stats.byLevel[levelName] = (stats.byLevel[levelName] || 0) + 1;
      stats.byType[typeName] = (stats.byType[typeName] || 0) + 1;
    });

    return stats;
  }

  saveLogsToFile(filename: string): void {
    // This is a placeholder. In a browser environment, you might want to use
    // the File System Access API or offer a download. In Node.js, you'd use the fs module.
    console.log(`Saving logs to ${filename}`);
    // Implementation depends on your environment (browser vs Node.js)
  }

  /**
   * Subscribe to log events with wildcards support
   * Examples:
   * - on('log.*', listener) - all logs
   * - on('log.OCPP.*', listener) - all OCPP logs
   * - on('log.*.ERROR', listener) - all error logs
   * - on('log.TRANSACTION.INFO', listener) - transaction info logs only
   * @returns Unsubscribe function
   */
  on(event: string, listener: (entry: LogEntry) => void): () => void {
    this.emitter.on(event, listener);
    this.audience.changed();
    return () => {
      this.emitter.off(event, listener);
      this.audience.changed();
    };
  }

  /**
   * Subscribe to log events (one-time only)
   */
  once(event: string, listener: (entry: LogEntry) => void): () => void {
    this.emitter.once(event, listener);
    this.audience.changed();
    return () => {
      this.emitter.off(event, listener);
      this.audience.changed();
    };
  }

  /**
   * Remove a specific listener
   */
  off(event: string, listener: (entry: LogEntry) => void): void {
    this.emitter.off(event, listener);
    this.audience.changed();
  }

  /**
   * Listen to all log events
   * @param listener Callback that receives (event, entry)
   */
  onAny(
    listener: (event: string | string[], entry: LogEntry) => void,
  ): () => void {
    this.emitter.onAny(listener);
    this.audience.changed();
    return () => {
      this.emitter.offAny(listener);
      this.audience.changed();
    };
  }

  /**
   * Remove listener from all events
   */
  offAny(listener: (event: string | string[], entry: LogEntry) => void): void {
    this.emitter.offAny(listener);
    this.audience.changed();
  }

  /**
   * Wait for a specific log event (Promise-based)
   * @param event Event name (supports wildcards)
   * @param timeout Optional timeout in milliseconds
   */
  async waitFor(event: string, timeout?: number): Promise<LogEntry> {
    return new Promise((resolve, reject) => {
      const timer = timeout
        ? setTimeout(() => {
            this.emitter.off(event, handler);
            this.audience.changed();
            reject(new Error(`Timeout waiting for log event: ${event}`));
          }, timeout)
        : null;

      const handler = (entry: LogEntry) => {
        if (timer) clearTimeout(timer);
        resolve(entry);
      };

      this.emitter.once(event, handler);
      this.audience.changed();
    });
  }
}
