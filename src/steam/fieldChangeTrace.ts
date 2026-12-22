/** `result` is the value read back after the write; it differs from `next` when the write did not stick. */
type FieldChangeTrace = (appId: number, field: string, previous: unknown, next: unknown, result: unknown) => void;

let trace: FieldChangeTrace | null = null;

/** Debug logging registers its writer here; `null` turns the trace off. */
export const setFieldChangeTrace = (next: FieldChangeTrace | null) => {
  trace = next;
};

export const traceFieldChange: FieldChangeTrace = (appId, field, previous, next, result) =>
  trace?.(appId, field, previous, next, result);

/** Write one field on a Steam object and report the change while debug logging is on. */
export const writeTraced = (appId: number, target: Record<string, any>, field: string, value: unknown) => {
  const previous = trace ? target[field] : undefined;
  target[field] = value;
  trace?.(appId, field, previous, value, target[field]);
};
