import {
  compactionPressure,
  type CompactionConfig,
  type CompactionPressure,
  type ModelLimits,
} from './advice.ts'

interface PressureInput {
  readonly tokens: number | undefined
  readonly trigger: number | undefined
  readonly config: CompactionConfig | undefined
  readonly limits: ModelLimits | undefined
}

export function resolvePressure({
  tokens,
  trigger,
  config,
  limits,
}: PressureInput): CompactionPressure {
  return compactionPressure({ config, limits, promptTokens: tokens, threshold: trigger })
}
