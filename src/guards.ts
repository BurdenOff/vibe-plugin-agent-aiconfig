/**
 * Input validation and the remote-change gate for the Bridle routes
 * (BOFF-25866).
 *
 * Every value the routes pass to the `bridle` CLI is checked here first, so
 * a request can never smuggle a flag (`--force`, `-o`) or a path into the
 * argument list. Mutating routes also pass the remote-change gate: the web
 * app reaches the agent through its tunnel, and a change to the AI tool
 * configuration of the machine is only made from there when the person
 * turned on "Allow Bridle changes from VibeControls" for that agent.
 */
import type { HostServices } from "@vibecontrols/plugin-sdk";

/**
 * Process-wide override, same convention as the agent's other remote gates
 * (`VIBECONTROLS_ALLOW_REMOTE_SHELL_TASK`, ...). The per-agent switch in the
 * web app writes the matching config key {@link REMOTE_BRIDLE_CONFIG_KEY}.
 */
export const REMOTE_BRIDLE_ENV = "VIBECONTROLS_ALLOW_REMOTE_BRIDLE";

/** Config-bag key the agent's gate reads for {@link REMOTE_BRIDLE_ENV}. */
export const REMOTE_BRIDLE_CONFIG_KEY = `security:${REMOTE_BRIDLE_ENV.toLowerCase()}`;

/** Stable error code the web app keys its "turn on remote changes" prompt on. */
export const REMOTE_BRIDLE_DENIED = "REMOTE_BRIDLE_DENIED";

/**
 * Harness ids Bridle 0.2.x accepts, short and long form. Bridle answers
 * "unknown harness" for anything else; checking here gives the same answer
 * without spawning it and keeps arbitrary strings out of the argv.
 */
export const BRIDLE_HARNESSES: ReadonlyArray<{
  id: string;
  aliases: readonly string[];
  name: string;
}> = [
  { id: "claude", aliases: ["claude-code"], name: "Claude Code" },
  { id: "opencode", aliases: [], name: "OpenCode" },
  { id: "goose", aliases: [], name: "Goose" },
  { id: "amp", aliases: ["amp-code"], name: "Amp" },
  { id: "copilot", aliases: ["copilot-cli"], name: "Copilot CLI" },
  { id: "crush", aliases: [], name: "Crush" },
  { id: "droid", aliases: [], name: "Droid" },
];

const HARNESS_IDS: ReadonlySet<string> = new Set(
  BRIDLE_HARNESSES.flatMap((h) => [h.id, ...h.aliases]),
);

/** Profile names: letters, digits, `.`, `_`, `-`; never a leading `-` or `.`. */
const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Bridle setting keys: `editor`, `default_harness`, `tui.view`, ... */
const CONFIG_KEY_RE = /^[a-z][a-z0-9_.]{0,63}$/;

/** `owner/repo` or an https GitHub URL, as `bridle install` takes them. */
const GITHUB_SHORT_RE =
  /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_.-]{1,100}$/;
const GITHUB_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_.-]{1,100}(?:\/(?:tree|blob)\/[A-Za-z0-9_./-]{1,200})?\/?$/;

export class BridleInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridleInputError";
  }
}

export function assertHarness(value: string): string {
  if (!HARNESS_IDS.has(value)) {
    throw new BridleInputError(
      `Unknown harness "${value}". Use one of: ${BRIDLE_HARNESSES.map((h) => h.id).join(", ")}.`,
    );
  }
  return value;
}

export function assertProfileName(value: string): string {
  if (!PROFILE_NAME_RE.test(value)) {
    throw new BridleInputError(
      "Profile names use letters, digits, '.', '_' and '-', start with a letter or digit and have at most 64 characters.",
    );
  }
  return value;
}

export function assertConfigKey(value: string): string {
  if (!CONFIG_KEY_RE.test(value)) {
    throw new BridleInputError(
      `"${value}" is not a Bridle setting. Settings look like editor, default_harness or marker_files.`,
    );
  }
  return value;
}

export function assertConfigValue(value: string): string {
  if (value.length === 0 || value.length > 512 || value.startsWith("-")) {
    throw new BridleInputError(
      "A setting value must have 1 to 512 characters and must not start with '-'.",
    );
  }
  return value;
}

export function assertInstallSource(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.includes("..") ||
    (!GITHUB_SHORT_RE.test(trimmed) && !GITHUB_URL_RE.test(trimmed))
  ) {
    throw new BridleInputError(
      "Give a GitHub repository as owner/repo or https://github.com/owner/repo.",
    );
  }
  return trimmed;
}

type GateHost = Pick<HostServices, "getConfig"> & {
  /**
   * Agent-provided gate (BOFF-25846): evaluates the locality of the current
   * request on the real outer request, then the env override, then the
   * persisted per-agent switch. Not in the SDK's `HostServices` type yet.
   */
  denyNonLocalMutation?: (envOverride: string) => Promise<string | null>;
};

/**
 * Decide whether a Bridle change may run for the current request. Returns
 * `null` when allowed, else the reason to show.
 *
 * Fails closed: an agent that cannot tell a local request from a tunnelled
 * one (no `denyNonLocalMutation` host service) only allows changes when the
 * operator set {@link REMOTE_BRIDLE_ENV}=1 for the whole process.
 */
export async function denyRemoteBridleChange(
  host: GateHost | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const gate = host?.denyNonLocalMutation;
  if (typeof gate === "function") {
    const denied = await gate(REMOTE_BRIDLE_ENV);
    return denied ? remoteDeniedMessage() : null;
  }
  if (env[REMOTE_BRIDLE_ENV] === "1") return null;
  return `${remoteDeniedMessage()} This agent is too old to tell local requests apart: update it with \`vibe update\`.`;
}

export function remoteDeniedMessage(): string {
  return (
    "Bridle changes from VibeControls are off for this agent. " +
    'Turn on "Allow Bridle changes from VibeControls" in the Bridle panel, ' +
    `or set ${REMOTE_BRIDLE_ENV}=1 on the agent, or run the command in a terminal on the agent's machine.`
  );
}
