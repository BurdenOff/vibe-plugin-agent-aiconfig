# @vibecontrols/vibe-plugin-agent-aiconfig

<!-- VIBECONTROLS_OSS_BODY_START -->

Manage the configuration profiles of AI coding tools (Claude Code, OpenCode, Goose, Amp, Copilot CLI, Crush and Droid) on the agent's machine with [Bridle](https://github.com/neiii/bridle): see which profile is active, then create, switch and delete profiles from the Bridle panel of the VibeControls web app or the agent's API.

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

- **Windows (x64):** `vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig install` downloads the checksum-verified Bridle 0.2.9 release into the agent's tools folder (`~/.boff/vibecontrols/tools/bridle/`). The agent runs it for you when you install the plugin from the web app and, on current agents, each time it starts with the plugin, so `vibe capability enable bridle` followed by `vibe restart` is enough. If the status command still says Bridle is missing, run the install command once yourself.
- **macOS and Linux:** install Bridle yourself with `brew install neiii/bridle/bridle`, the Bridle installer (`curl --proto '=https' --tlsv1.2 -LsSf https://github.com/neiii/bridle/releases/download/v0.2.9/bridle-installer.sh | sh`) or `cargo install bridle`; the status command prints the one that fits the machine.
- Anywhere: set `BRIDLE_BIN` to the full path of a `bridle` binary.

The plugin looks for `bridle` in `BRIDLE_BIN`, the agent's tools folder and the agent's `PATH`, then in the folders the installers use (`~/.cargo/bin` or `$CARGO_HOME/bin`, `~/.local/bin`, and the Homebrew and `/usr/local/bin` folders). So a Bridle you install while the agent runs is found at once, without restarting the agent.

## What it does

The plugin adds `/api/bridle/*` routes to the agent. The VibeControls web app uses them in its Bridle panel, and you can call them on the agent yourself:

| Route                                              | What it does                                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /api/bridle/overview`                         | Is Bridle installed, its version, `bridle status`, and whether this caller may change things |
| `GET /api/bridle/profiles/<harness>`               | `bridle profile list <harness>`                                                              |
| `GET /api/bridle/profiles/<harness>/<name>`        | `bridle profile show` (model, MCP servers, skills, commands, agents)                         |
| `POST /api/bridle/profiles/<harness>`              | `bridle profile create`, body `{ "name": "work", "fromCurrent": true }`                      |
| `PUT /api/bridle/profiles/<harness>/<name>/switch` | `bridle profile switch`                                                                      |
| `DELETE /api/bridle/profiles/<harness>/<name>`     | `bridle profile delete`                                                                      |
| `POST /api/bridle/init`                            | `bridle init`                                                                                |

Harnesses are `claude`, `opencode`, `goose`, `amp`, `copilot`, `crush` and `droid` (Bridle's long ids such as `claude-code` work too). Profile names use letters, digits, `.`, `_` and `-`.

`bridle install <owner/repo>` asks which skills, agents, commands and MCP servers to install, so it only runs in a terminal: `POST /api/bridle/install` checks the source and answers with the command to run on the agent's machine.

Errors come back with a status and a code: `400 BRIDLE_INVALID_INPUT`, `403 REMOTE_BRIDLE_DENIED`, `409 BRIDLE_NOT_INSTALLED` (with `installCommand`), `409 BRIDLE_NEEDS_TERMINAL` (with `command`) and `422 BRIDLE_COMMAND_FAILED` (with Bridle's own message).

### Changes over the tunnel are off by default

Reads work for every caller the agent lets in. Creating, switching and deleting profiles, `init` and `config set` change the AI tool configuration of the machine, so the plugin only runs them for a local caller, unless you allow them from VibeControls:

- in the web app: Bridle panel, **Allow Bridle changes from VibeControls** (stored on the agent as `security:vibecontrols_allow_remote_bridle`), or
- on the agent: `VIBECONTROLS_ALLOW_REMOTE_BRIDLE=1`.

A refused change answers `403 REMOTE_BRIDLE_DENIED` with the `bridle` command, so you can run it in a terminal instead. Commands the plugin hands out start with `BRIDLE_CONFIG_DIR=…` (PowerShell: `$env:BRIDLE_CONFIG_DIR=…;`): the plugin keeps Bridle's profiles per agent profile, and the prefix makes the terminal use the same ones. `GET /api/bridle/overview` returns that prefix as `commandPrefix`.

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
