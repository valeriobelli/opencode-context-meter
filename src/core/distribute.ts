export function distribute(values: readonly number[], total: number): number[] {
  const sum = values.reduce((a, b) => a + b, 0)

  if (sum === 0) {
    return values.map(() => 0)
  }

  const exact = values.map((value) => (value / sum) * total)
  const result = exact.map(Math.floor)
  let remaining = total - result.reduce((a, b) => a + b, 0)
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction)

  for (const item of order) {
    if (remaining <= 0) {
      break
    }

    result[item.index] = (result[item.index] ?? 0) + 1
    remaining -= 1
  }

  return result
}
