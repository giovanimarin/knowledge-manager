// Shared nearest-rank statistics; empty measurements are unknown, never zero.
export function percentiles(samples) {
  if (samples.some((n) => !Number.isFinite(n) || n < 0))
    throw new Error("Invalid latency sample");
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: sorted.length,
    ...Object.fromEntries(
      [50, 95, 99].map((p) => [
        `p${p}Ms`,
        sorted.length ? sorted[Math.ceil((p / 100) * sorted.length) - 1] : null,
      ]),
    ),
  };
}

export function fraction(numerator, denominator) {
  return {
    numerator,
    denominator,
    value: denominator ? numerator / denominator : null,
  };
}
