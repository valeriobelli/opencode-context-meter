import { registerHooks } from 'node:module'

// Source files use extensionless relative imports, as Bun and OpenCode Desktop resolve them; Node does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('.') || /\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(specifier, context)
    }

    try {
      return nextResolve(`${specifier}.ts`, context)
    } catch {
      return nextResolve(specifier, context)
    }
  },
})
