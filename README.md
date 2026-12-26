# @vibecontrols/vibe-plugin-agent-aiconfig

<!-- VIBECONTROLS_OSS_BODY_START -->

> Cross-harness AI configuration management via Bridle — sync prompts + settings.

## Install

```bash
vibe plugin install @vibecontrols/vibe-plugin-agent-aiconfig
```

Or install the npm package directly into an existing project that hosts the VibeControls agent:

```bash
bun add @vibecontrols/vibe-plugin-agent-aiconfig
# or
npm install @vibecontrols/vibe-plugin-agent-aiconfig
```

### Bridle

The plugin drives the [Bridle](https://github.com/neiii/bridle) CLI. Check for it with:

```bash
vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig status
```

- **Windows (x64):** `vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig install` downloads the checksum-verified Bridle 0.2.9 release into the agent's tools folder (`~/.boff/vibecontrols/tools/bridle/`). The agent also runs this when the plugin is installed.
- **macOS and Linux:** install Bridle yourself with `brew install neiii/bridle/bridle`, the Bridle installer (`curl --proto '=https' --tlsv1.2 -LsSf https://github.com/neiii/bridle/releases/download/v0.2.9/bridle-installer.sh | sh`) or `cargo install bridle`; the status command prints the one that fits the machine.
- Anywhere: set `BRIDLE_BIN` to the full path of a `bridle` binary.

## How it works

**Agent** plugins extend the agent itself with cross-cutting capabilities (state backup / restore, AI-provider configuration, etc.). They are not tied to a single meta plugin contract.

## More

- npm: <https://www.npmjs.com/package/@vibecontrols/vibe-plugin-agent-aiconfig>
- Source: <https://github.com/BurdenOff/vibe-plugin-agent-aiconfig>
- Plugin contract / SDK: <https://github.com/BurdenOff/vibecontrols-plugin-sdk>
- Plugin catalogue: <https://vibecontrols.com/plugins/agent-aiconfig>

<!-- VIBECONTROLS_OSS_BODY_END -->

<!-- VIBECONTROLS_OSS_FOOTER_START -->

---

## About VibeControls

**VibeControls** is the agentic engineering mission control for AI-native teams. Vibe-plugins extend the VibeControls agent with new providers, tools, sessions, tunnels, storage backends, and security stages.

- Website: <https://vibecontrols.com>
- Documentation: <https://docs.vibecontrols.com>
- Plugin SDK: <https://github.com/BurdenOff/vibecontrols-plugin-sdk>
- All plugins: <https://github.com/BurdenOff?q=vibe-plugin-&type=all>

## License

Released under the [MIT License](./LICENSE).

Copyright (c) 2026 Burdenoff Consultancy Services Private Limited, Algoshred Technologies Private Limited, and all its sister companies.

Maintainer: **Vignesh T.V** — <https://github.com/tvvignesh>

**Note**: this plugin is open source under MIT. The `@vibecontrols/agent` runtime that loads and orchestrates plugins is **closed source** and proprietary to Burdenoff Consultancy Services Pvt. Ltd. If you want a fully self-hostable agent, please open an issue or contact the maintainer.

<!-- VIBECONTROLS_OSS_FOOTER_END -->
