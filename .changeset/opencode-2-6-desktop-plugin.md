---
'opencode-context-meter': minor
---

Support OpenCode 2.6. OpenCode Desktop 2.6 no longer loads Electron GUI bundles, so the desktop part is now a plugin folder (`src/plugin.toml`) that Desktop loads directly, with no build step, with the same composer pill, `/context` command, side panel menu item and Context tab. It requests only the `server-rpc` capability. The plugin now requires OpenCode 2.6 or later; stay on 0.3 for earlier releases.
