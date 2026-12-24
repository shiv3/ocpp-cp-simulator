import { expect } from "vitest";
import { validateLayerConfig } from "../config";

export const expectInvalid = (value: unknown, paths: string[] = []) => {
  const result = validateLayerConfig(value);

  expect(result.ok).toBe(false);
  if (!result.ok) {
    for (const path of paths) {
      expect(result.errors.some((error) => error.includes(path))).toBe(true);
    }
  }
};

export const expectValid = (value: unknown) => {
  const result = validateLayerConfig(value);

  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(result.errors.join("\n"));
  }
  return result.config;
};
