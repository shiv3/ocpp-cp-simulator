import { NETWORK_SIM_LIMITS } from "./limits";

export const nullRecord = <T>(): Record<string, T> =>
  Object.create(null) as Record<string, T>;

export class SnapshotError extends Error {}

interface SnapshotEntry {
  clone: unknown;
  serializedBytes?: number;
}

export interface SnapshotBudget {
  nodes: number;
  serializedBytes: number;
  seen: WeakMap<object, SnapshotEntry>;
  errors: string[];
}

interface SnapshotValue {
  emitted: boolean;
  value: unknown;
}

const addSnapshotBytes = (budget: SnapshotBudget, bytes: number): void => {
  budget.serializedBytes += bytes;
  if (budget.serializedBytes > NETWORK_SIM_LIMITS.maxSerializedBytes) {
    throw new SnapshotError(
      `config serialized form exceeds ${NETWORK_SIM_LIMITS.maxSerializedBytes} UTF-8 bytes`,
    );
  }
};

const addSnapshotNode = (budget: SnapshotBudget): void => {
  budget.nodes += 1;
  if (budget.nodes > NETWORK_SIM_LIMITS.maxSnapshotNodes) {
    throw new SnapshotError(
      `config snapshot exceeds ${NETWORK_SIM_LIMITS.maxSnapshotNodes} nodes`,
    );
  }
};

const addJsonStringBytes = (value: string, budget: SnapshotBudget): void => {
  addSnapshotBytes(budget, 1);
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit === 0x22 || codeUnit === 0x5c) {
      addSnapshotBytes(budget, 2);
    } else if (
      codeUnit === 0x08 ||
      codeUnit === 0x09 ||
      codeUnit === 0x0a ||
      codeUnit === 0x0c ||
      codeUnit === 0x0d
    ) {
      addSnapshotBytes(budget, 2);
    } else if (codeUnit <= 0x1f) {
      addSnapshotBytes(budget, 6);
    } else if (codeUnit <= 0x7f) {
      addSnapshotBytes(budget, 1);
    } else if (codeUnit <= 0x7ff) {
      addSnapshotBytes(budget, 2);
    } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
        addSnapshotBytes(budget, 4);
        index += 1;
      } else {
        addSnapshotBytes(budget, 6);
      }
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      addSnapshotBytes(budget, 6);
    } else {
      addSnapshotBytes(budget, 3);
    }
  }
  addSnapshotBytes(budget, 1);
};

const addPrimitiveJsonBytes = (
  value: unknown,
  budget: SnapshotBudget,
  path: string,
): void => {
  if (typeof value === "string") {
    addJsonStringBytes(value, budget);
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      budget.errors.push(`${path}: non-finite numbers are not allowed`);
      addSnapshotBytes(budget, 4);
      return;
    }
    const token = String(Object.is(value, -0) ? 0 : value);
    addSnapshotBytes(budget, token.length);
  } else if (typeof value === "boolean") {
    addSnapshotBytes(budget, value ? 4 : 5);
  } else if (value === null) {
    addSnapshotBytes(budget, 4);
  } else {
    throw new SnapshotError(
      `${path}: config serialized form contains an invalid ${typeof value} value`,
    );
  }
};

export const snapshotOwnSerializableValue = (
  value: unknown,
  budget: SnapshotBudget,
  path: string,
  depth: number,
): SnapshotValue => {
  if (depth > NETWORK_SIM_LIMITS.maxSnapshotDepth) {
    throw new SnapshotError(
      `${path}: snapshot nesting exceeds depth ${NETWORK_SIM_LIMITS.maxSnapshotDepth}`,
    );
  }
  if (typeof value === "function") {
    throw new SnapshotError(`${path}: functions are not allowed`);
  }
  if (typeof value !== "object" || value === null) {
    addSnapshotNode(budget);
    addPrimitiveJsonBytes(value, budget, path);
    return {
      emitted: true,
      value,
    };
  }

  const isArray = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (
    (isArray && prototype !== Array.prototype) ||
    (!isArray && prototype !== Object.prototype)
  ) {
    throw new SnapshotError(`${path}: expected a plain JSON object or array`);
  }

  const existing = budget.seen.get(value);
  if (existing !== undefined) {
    if (existing.serializedBytes === undefined) {
      throw new SnapshotError(
        `${path}: config serialized form is invalid (cyclic reference)`,
      );
    }
    addSnapshotBytes(budget, existing.serializedBytes);
    return { emitted: true, value: existing.clone };
  }
  addSnapshotNode(budget);

  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length > NETWORK_SIM_LIMITS.maxSnapshotNodes - budget.nodes) {
    throw new SnapshotError(
      `config snapshot exceeds ${NETWORK_SIM_LIMITS.maxSnapshotNodes} nodes`,
    );
  }
  const getOwnDataDescriptor = (key: string | symbol) => {
    const propertyPath =
      isArray && typeof key === "string" && key !== "length"
        ? `${path}[${key}]`
        : `${path}.${String(key)}`;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      throw new SnapshotError(`${propertyPath}: property changed while read`);
    }
    if (typeof key === "symbol") {
      throw new SnapshotError(
        `${propertyPath}: symbol properties are not allowed`,
      );
    }
    if (!("value" in descriptor)) {
      throw new SnapshotError(
        `${propertyPath}: accessor properties are not allowed`,
      );
    }
    if (!descriptor.enumerable && !(isArray && key === "length")) {
      throw new SnapshotError(
        `${propertyPath}: non-enumerable properties are not allowed`,
      );
    }
    return descriptor;
  };

  if (isArray) {
    const lengthDescriptor = getOwnDataDescriptor("length");
    const length = lengthDescriptor.value;
    if (
      typeof length !== "number" ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > NETWORK_SIM_LIMITS.maxActions
    ) {
      throw new SnapshotError(
        `${path}.length: arrays may contain at most ${NETWORK_SIM_LIMITS.maxActions} entries`,
      );
    }
    for (let index = 0; index < length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        throw new SnapshotError(
          `${path}[${index}]: sparse arrays are not allowed`,
        );
      }
    }
    for (const key of ownKeys) {
      getOwnDataDescriptor(key);
      if (typeof key !== "string") {
        throw new SnapshotError(
          `${path}.${String(key)}: symbol properties are not allowed`,
        );
      }
      if (key === "length") {
        continue;
      }
      const index = Number(key);
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= length ||
        String(index) !== key
      ) {
        throw new SnapshotError(
          `${path}.${key}: non-index array properties are not allowed`,
        );
      }
    }

    const clone: unknown[] = [];
    Object.defineProperty(clone, "toJSON", {
      configurable: true,
      value: undefined,
      writable: true,
    });
    const entry: SnapshotEntry = { clone };
    budget.seen.set(value, entry);
    const serializedStart = budget.serializedBytes;
    addSnapshotBytes(budget, 1);
    for (let index = 0; index < length; index += 1) {
      if (index > 0) {
        addSnapshotBytes(budget, 1);
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (
        descriptor === undefined ||
        !("value" in descriptor) ||
        !descriptor.enumerable
      ) {
        throw new SnapshotError(
          `${path}[${index}]: property changed while read`,
        );
      }
      const child = snapshotOwnSerializableValue(
        descriptor.value,
        budget,
        `${path}[${index}]`,
        depth + 1,
      );
      Object.defineProperty(clone, String(index), {
        configurable: true,
        enumerable: true,
        value: child.value,
        writable: true,
      });
    }
    addSnapshotBytes(budget, 1);
    entry.serializedBytes = budget.serializedBytes - serializedStart;
    entry.clone = Object.freeze(clone);
    return { emitted: true, value: entry.clone };
  }

  for (const key of ownKeys) {
    getOwnDataDescriptor(key);
  }
  const clone = nullRecord<unknown>();
  const entry: SnapshotEntry = { clone };
  budget.seen.set(value, entry);
  const serializedStart = budget.serializedBytes;
  let emittedProperties = 0;
  addSnapshotBytes(budget, 1);
  for (const key of ownKeys) {
    const descriptor = getOwnDataDescriptor(key);
    if (typeof key !== "string") {
      throw new SnapshotError(
        `${path}.${String(key)}: symbol properties are not allowed`,
      );
    }
    if (emittedProperties > 0) {
      addSnapshotBytes(budget, 1);
    }
    addJsonStringBytes(key, budget);
    addSnapshotBytes(budget, 1);
    emittedProperties += 1;
    const child = snapshotOwnSerializableValue(
      descriptor.value,
      budget,
      `${path}.${key}`,
      depth + 1,
    );
    clone[key] = child.value;
  }
  addSnapshotBytes(budget, 1);
  entry.serializedBytes = budget.serializedBytes - serializedStart;
  entry.clone = Object.freeze(clone);
  return { emitted: true, value: entry.clone };
};
