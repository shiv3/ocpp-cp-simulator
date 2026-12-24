export type FacadeDispatchResult =
  | { readonly handled: true; readonly value: unknown }
  | { readonly handled: false };

export function handled(value: unknown): FacadeDispatchResult {
  return { handled: true, value };
}
