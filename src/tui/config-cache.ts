interface Located {
  readonly directory: string
}

export interface ConfigCacheDeps<Location extends Located, Config> {
  read(location: Location): Promise<Config>
  onChange(): void
}

export interface ConfigCache<Location extends Located, Config> {
  /** Starts a read unless the directory is cached or already being read. */
  load(location: Location): void
  get(location: Location): Config | undefined
  /** Drops every cached value and every read in flight. */
  invalidate(): void
}

/**
 * Caches successful config reads per directory. A failed read leaves the directory unset, so the
 * next `load` tries again; a read that finishes after `invalidate` is dropped.
 */
export function createConfigCache<Location extends Located, Config>(
  deps: ConfigCacheDeps<Location, Config>,
): ConfigCache<Location, Config> {
  const values = new Map<string, Config>()
  const pending = new Set<string>()
  let generation = 0

  return {
    load(location) {
      const key = location.directory

      if (values.has(key) || pending.has(key)) {
        return
      }

      pending.add(key)
      const started = generation

      void Promise.resolve(location)
        .then((current) => deps.read(current))
        .then(
          (config) => {
            if (generation === started) {
              pending.delete(key)
              values.set(key, config)
              deps.onChange()
            }
          },
          () => {
            if (generation === started) {
              pending.delete(key)
            }
          },
        )
    },
    get: (location) => values.get(location.directory),
    invalidate() {
      generation += 1
      pending.clear()
      values.clear()
      deps.onChange()
    },
  }
}
