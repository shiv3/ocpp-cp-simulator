/**
 * The charger engine's state between runs (see `engine_state` in the schema):
 * one JSON document per charge point. The repository stores text; reading it
 * back into a state is `parsePersistedEngineState`.
 */
export interface EngineStateRepository {
  load(cpId: string): unknown;
  save(cpId: string, state: unknown): void;
}

/** A charge point without a database: nothing is stored. */
export class NoopEngineStateRepository implements EngineStateRepository {
  load(_cpId: string): unknown {
    return null;
  }

  save(_cpId: string, _state: unknown): void {}
}
