/** Runs `fn` once. Every caller gets the same promise, so a second caller waits for the first run to end (F2). */
export function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= fn());
}
