/**
 * vibe-plugin-bridle
 *
 * Profiles of AI coding tools, managed through the Bridle CLI. Exposes REST
 * routes to read Bridle's status, list, show, create, switch and delete
 * profiles across Claude Code, OpenCode, Goose, Amp, Copilot CLI, Crush and
 * Droid, and to read and change Bridle settings.
 *
 * Reads run for every caller the agent lets through. Changes run for a
 * local caller, or over the tunnel only when the agent's remote switch for
 * Bridle is on (BOFF-25866, see ./guards.ts).
 */

import { readFileSync } from "node:fs";
import { Elysia, t } from "elysia";
import type {
  HostServices,
  ProfileContext,
  VibePlugin,
  VibePluginFactory,
} from "@vibecontrols/plugin-sdk";
import {
  BoundLogger,
  TelemetryEmitter,
  createLifecycleHooks,
} from "@vibecontrols/plugin-sdk";
import { currentPlatform } from "@vibecontrols/plugin-sdk/install";
import {
  runBridle,
  terminalPrefix,
  type BridleResult,
  type SpawnBridle,
} from "./cli.js";
import {
  BRIDLE_HARNESSES,
  BridleInputError,
  REMOTE_BRIDLE_CONFIG_KEY,
  REMOTE_BRIDLE_DENIED,
  REMOTE_BRIDLE_ENV,
  assertConfigKey,
  assertConfigValue,
  assertHarness,
  assertInstallSource,
  assertProfileName,
  denyRemoteBridleChange,
} from "./guards.js";
import {
  BRIDLE_DOWNLOADS,
  BRIDLE_PREREQ,
  BRIDLE_VERSION,
  createBridlePrereqsRoutes,
  detectBridleInstallCommand,
  resolveBridleBinary,
  type BridlePrerequisite,
} from "./prereqs.js";

// ── Route helpers ───────────────────────────────────────────────────────

type SetStatus = { status?: number | string };

/** Error answer every route uses: a sentence to show plus a stable code. */
function fail(
  set: SetStatus,
  status: number,
  code: string,
  error: string,
  extra: Record<string, unknown> = {},
) {
  set.status = status;
  return { status: "error" as const, code, error, ...extra };
}

/** Map a failed Bridle run to 409 (not installed) or 422 (command failed). */
function bridleFailure(set: SetStatus, result: BridleResult) {
  if (result.missing) {
    return fail(set, 409, "BRIDLE_NOT_INSTALLED", result.output, {
      installCommand: detectBridleInstallCommand(),
    });
  }
  return fail(set, 422, "BRIDLE_COMMAND_FAILED", result.output);
}

function inputFailure(set: SetStatus, err: unknown) {
  if (err instanceof BridleInputError) {
    return fail(set, 400, "BRIDLE_INVALID_INPUT", err.message);
  }
  throw err;
}

export interface BridleRouteOptions {
  dataDir?: string;
  /** The agent's host services, set once the plugin is initialised. */
  getHost: () => HostServices | null;
  /** Tests inject these; production resolves and spawns the real binary. */
  resolveBinary?: () => string | null;
  /** Platform the terminal commands are written for; the agent's own by default. */
  platform?: NodeJS.Platform;
  spawn?: SpawnBridle;
}

// ── Routes ───────────────────────────────────────────────────────────────

export function createBridleRoutes(options: BridleRouteOptions) {
  const exec = (args: string[], jsonOutput = true) =>
    runBridle(args, {
      jsonOutput,
      dataDir: options.dataDir,
      resolveBinary: options.resolveBinary,
      spawn: options.spawn,
    });
  const resolveBin = options.resolveBinary ?? (() => resolveBridleBinary());
  /** Prefix that points a terminal's bridle at this profile's store. */
  const commandPrefix = terminalPrefix(options.dataDir, options.platform);
  /** The command a person can run in a terminal on the agent's machine. */
  const shellCommand = (args: string[]) =>
    `${commandPrefix}${["bridle", ...args].join(" ")}`;

  /** The 403 answer for a change the remote gate refuses, else null. */
  const guardChange = async (set: SetStatus, command: string[]) => {
    const denied = await denyRemoteBridleChange(options.getHost());
    if (!denied) return null;
    return fail(set, 403, REMOTE_BRIDLE_DENIED, denied, {
      command: shellCommand(command),
      configKey: REMOTE_BRIDLE_CONFIG_KEY,
      envOverride: REMOTE_BRIDLE_ENV,
    });
  };

  const version = async (): Promise<BridleResult> => {
    const result = await exec(["--version"], false);
    return result.ok
      ? { ...result, output: result.output.replace(/^bridle\s+/i, "").trim() }
      : result;
  };

  return (
    new Elysia()
      // One call for the panel's first paint: is Bridle there, which
      // version, may this caller change things, and Bridle's own status.
      .get("/overview", async () => {
        const remoteChangesAllowed =
          (await denyRemoteBridleChange(options.getHost())) === null;
        const base = {
          harnesses: BRIDLE_HARNESSES.map(({ id, name }) => ({ id, name })),
          remoteChangesAllowed,
          remoteConfigKey: REMOTE_BRIDLE_CONFIG_KEY,
          supportedVersion: BRIDLE_VERSION,
          // Put in front of a `bridle …` command so it uses this profile's
          // Bridle store, the one the panel lists.
          commandPrefix,
        };
        if (!resolveBin()) {
          return {
            ...base,
            installed: false,
            installCommand: detectBridleInstallCommand(),
            canDownload: Boolean(BRIDLE_DOWNLOADS[currentPlatform()]),
          };
        }
        const [ver, status] = await Promise.all([version(), exec(["status"])]);
        return {
          ...base,
          installed: true,
          version: ver.ok ? ver.output : null,
          status: status.ok ? (status.parsed ?? status.output) : null,
          statusError: status.ok ? null : status.output,
        };
      })

      // Status
      .get("/status", async ({ set }) => {
        const result = await exec(["status"]);
        return result.ok
          ? { status: "ok", data: result.parsed ?? result.output }
          : bridleFailure(set, result);
      })

      // Init
      .post("/init", async ({ set }) => {
        const denied = await guardChange(set, ["init"]);
        if (denied) return denied;
        const result = await exec(["init"], false);
        return result.ok
          ? { status: "ok", message: result.output }
          : bridleFailure(set, result);
      })

      // List profiles
      .get(
        "/profiles/:harness",
        async ({ params, set }) => {
          try {
            assertHarness(params.harness);
          } catch (err) {
            return inputFailure(set, err);
          }
          const result = await exec(["profile", "list", params.harness]);
          return result.ok
            ? { profiles: result.parsed ?? result.output }
            : bridleFailure(set, result);
        },
        { params: t.Object({ harness: t.String() }) },
      )

      // Show profile
      .get(
        "/profiles/:harness/:name",
        async ({ params, set }) => {
          try {
            assertHarness(params.harness);
            assertProfileName(params.name);
          } catch (err) {
            return inputFailure(set, err);
          }
          const result = await exec([
            "profile",
            "show",
            params.harness,
            params.name,
          ]);
          return result.ok
            ? { profile: result.parsed ?? result.output }
            : bridleFailure(set, result);
        },
        { params: t.Object({ harness: t.String(), name: t.String() }) },
      )

      // Create profile
      .post(
        "/profiles/:harness",
        async ({ params, body, set }) => {
          try {
            assertHarness(params.harness);
            assertProfileName(body.name);
          } catch (err) {
            return inputFailure(set, err);
          }
          const args = ["profile", "create", params.harness, body.name];
          if (body.fromCurrent) args.push("--from-current");
          const denied = await guardChange(set, args);
          if (denied) return denied;
          const result = await exec(args, false);
          return result.ok
            ? { status: "ok", message: result.output }
            : bridleFailure(set, result);
        },
        {
          params: t.Object({ harness: t.String() }),
          body: t.Object({
            name: t.String({ minLength: 1 }),
            fromCurrent: t.Optional(t.Boolean()),
          }),
        },
      )

      // Switch profile
      .put(
        "/profiles/:harness/:name/switch",
        async ({ params, set }) => {
          try {
            assertHarness(params.harness);
            assertProfileName(params.name);
          } catch (err) {
            return inputFailure(set, err);
          }
          const args = ["profile", "switch", params.harness, params.name];
          const denied = await guardChange(set, args);
          if (denied) return denied;
          const result = await exec(args, false);
          return result.ok
            ? { status: "ok", message: result.output }
            : bridleFailure(set, result);
        },
        { params: t.Object({ harness: t.String(), name: t.String() }) },
      )

      // Delete profile
      .delete(
        "/profiles/:harness/:name",
        async ({ params, set }) => {
          try {
            assertHarness(params.harness);
            assertProfileName(params.name);
          } catch (err) {
            return inputFailure(set, err);
          }
          const args = ["profile", "delete", params.harness, params.name];
          const denied = await guardChange(set, args);
          if (denied) return denied;
          const result = await exec(args, false);
          return result.ok
            ? { status: "ok", message: result.output }
            : bridleFailure(set, result);
        },
        { params: t.Object({ harness: t.String(), name: t.String() }) },
      )

      // Diff profiles
      .get(
        "/profiles/:harness/:name/diff",
        async ({ params, query, set }) => {
          try {
            assertHarness(params.harness);
            assertProfileName(params.name);
            if (query.other) assertProfileName(query.other);
          } catch (err) {
            return inputFailure(set, err);
          }
          const args = ["profile", "diff", params.harness, params.name];
          if (query.other) args.push(query.other);
          const result = await exec(args, false);
          return result.ok
            ? { diff: result.output }
            : bridleFailure(set, result);
        },
        {
          params: t.Object({ harness: t.String(), name: t.String() }),
          query: t.Object({ other: t.Optional(t.String()) }),
        },
      )

      // Install from GitHub. Bridle 0.2.x asks which components to install
      // and into which harnesses, and refuses to run without a terminal
      // ("Interactive mode requires a terminal"). So the route never spawns
      // it: it answers with the command to run in a terminal on the agent.
      .post(
        "/install",
        ({ body, set }) => {
          let source: string;
          try {
            source = assertInstallSource(body.source);
          } catch (err) {
            return inputFailure(set, err);
          }
          const args = ["install", source];
          if (body.force) args.push("--force");
          return fail(
            set,
            409,
            "BRIDLE_NEEDS_TERMINAL",
            "Bridle asks which skills, agents, commands and MCP servers to install and into which harnesses, so it only runs in a terminal. Run the command in a terminal on the agent's machine.",
            { command: shellCommand(args) },
          );
        },
        {
          body: t.Object({
            source: t.String({ minLength: 1 }),
            force: t.Optional(t.Boolean()),
          }),
        },
      )

      // Config get
      .get(
        "/config/:key",
        async ({ params, set }) => {
          try {
            assertConfigKey(params.key);
          } catch (err) {
            return inputFailure(set, err);
          }
          const result = await exec(["config", "get", params.key], false);
          return result.ok
            ? { key: params.key, value: result.output }
            : bridleFailure(set, result);
        },
        { params: t.Object({ key: t.String() }) },
      )

      // Config set
      .put(
        "/config/:key",
        async ({ params, body, set }) => {
          try {
            assertConfigKey(params.key);
            assertConfigValue(body.value);
          } catch (err) {
            return inputFailure(set, err);
          }
          const denied = await guardChange(set, [
            "config",
            "set",
            params.key,
            "<value>",
          ]);
          if (denied) return denied;
          const result = await exec(
            ["config", "set", params.key, body.value],
            false,
          );
          return result.ok ? { status: "ok" } : bridleFailure(set, result);
        },
        {
          params: t.Object({ key: t.String() }),
          body: t.Object({ value: t.String() }),
        },
      )

      // Health check
      .get("/health", async () => {
        const ver = await version();
        if (ver.ok) return { ok: true, installed: true, version: ver.output };
        return {
          ok: false,
          installed: !ver.missing,
          installCommand: detectBridleInstallCommand(),
          message: ver.output,
        };
      })

      // Prerequisite protocol endpoints (/api/bridle/prereqs/{status,install,uninstall})
      .use(createBridlePrereqsRoutes())
  );
}

// ── Plugin Export ────────────────────────────────────────────────────────

const PLUGIN_NAME = "bridle";
function readPackageVersion(): string {
  try {
    const pkgPath = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      return parsed.version.trim();
    }
  } catch {
    /* fallback below if package.json is unavailable */
  }
  return "0.0.0";
}

type BridleVibePlugin = VibePlugin & {
  prerequisites?: BridlePrerequisite[];
};

const PLUGIN_VERSION = readPackageVersion();

/**
 * Plugin contract V2 factory. Builds a fresh VibePlugin (with its own
 * lifecycle/telemetry) per call. Bridle CLI invocations are stateless
 * subprocess spawns; the only state is the host services handed to
 * `onInit`, which the remote-change gate reads.
 */
export const createPlugin: VibePluginFactory = (
  ctx: ProfileContext,
): VibePlugin => {
  let host: HostServices | null = null;
  const lifecycle = createLifecycleHooks({
    name: PLUGIN_NAME,
    telemetryEventName: `${PLUGIN_NAME}.ready`,
    onInit: (hostServices: HostServices) => {
      host = hostServices;
      const log = new BoundLogger(hostServices.logger, PLUGIN_NAME);
      log.info("Bridle plugin ready");
      new TelemetryEmitter(
        PLUGIN_NAME,
        PLUGIN_VERSION,
        hostServices,
      ).emitReady();
    },
  });

  const plugin: BridleVibePlugin = {
    capabilities: {
      storage: "rw",
      secrets: "read",
      subprocess: true,
      broadcast: true,
    },
    name: PLUGIN_NAME,
    version: PLUGIN_VERSION,
    description:
      "AI coding tool profiles with Bridle (Claude Code, OpenCode, Goose and more): list, show, create, switch and delete",
    tags: ["backend", "cli", "integration"],
    cliCommand: PLUGIN_NAME,
    apiPrefix: "/api/bridle",
    prerequisites: [BRIDLE_PREREQ],

    createRoutes() {
      return createBridleRoutes({ dataDir: ctx.dataDir, getHost: () => host });
    },

    onServerStart: lifecycle.onServerStart,
    onServerStop: lifecycle.onServerStop,
  };

  return plugin;
};

export {
  BRIDLE_HARNESSES,
  REMOTE_BRIDLE_CONFIG_KEY,
  REMOTE_BRIDLE_DENIED,
  REMOTE_BRIDLE_ENV,
} from "./guards.js";
export { cleanBridleError } from "./cli.js";
export {
  BRIDLE_DOWNLOADS,
  BRIDLE_PREREQ,
  BRIDLE_VERSION,
  bridleInstallDirs,
  createBridlePrereqsRoutes,
  detectBridleInstallCommand,
  formatBridleInstallMessage,
  resolveBridleBinary,
  type BridlePrereqsOptions,
  type BridlePrerequisite,
  type PrereqInstallResponse,
  type PrereqStatusResponse,
} from "./prereqs.js";
