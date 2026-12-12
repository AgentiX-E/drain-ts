/**
 * Error normalization helpers.
 *
 * TypeScript allows anything to be thrown (`throw "boom"`, `throw { code }`),
 * while every error-handling site in this library needs a real `Error`
 * instance (for `message`, stack traces and `onError` callbacks). These two
 * helpers centralize that narrowing so the same logic is not repeated — and
 * independently under-tested — at every call site.
 */

/**
 * Narrows an unknown thrown value to an `Error`.
 *
 * Non-`Error` values are stringified into the message, so a thrown string
 * survives as `new Error("boom")`.
 */
export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/**
 * Extracts a human-readable message from an unknown thrown value.
 *
 * Unlike {@link toError} this keeps the raw stringification of non-`Error`
 * values, which is what log lines want (`"boom"` instead of `"Error: boom"`).
 */
export function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
