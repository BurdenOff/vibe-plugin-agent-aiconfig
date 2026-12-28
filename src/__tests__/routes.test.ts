import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostServices } from "@vibecontrols/plugin-sdk";
import {
  cleanBridleError,
  resolveBridleEnv,
  terminalPrefix,
  type SpawnBridle,
} from "../cli.js";
import {
  REMOTE_BRIDLE_CONFIG_KEY,
  REMOTE_BRIDLE_DENIED,
  REMOTE_BRIDLE_ENV,
  assertInstallSource,
  denyRemoteBridleChange,
} from "../guards.js";
import { createBridleRoutes } from "../index.js";

type Call = { argv: string[]; env: Record<string, string | undefined> };

/** A fake bridle: records each call and answers from the given table. */
function fakeBridle(
  answers: Record<
    string,
    { exitCode?: number; stdout?: string; stderr?: string }
  > = {},
) {
  const calls: Call[] = [];
  const spawn: SpawnBridle = async (argv, env) => {
    calls.push({ argv, env });
    const key = argv.slice(1).join(" ");
    const answer = answers[key] ?? { stdout: "" };
    return {
      exitCode: answer.exitCode ?? 0,
      stdout: answer.stdout ?? "",
      stderr: answer.stderr ?? "",
    };
  };
  return { calls, spawn };
}

/** Host whose gate allows (null) or refuses (a reason) every change. */
function host(denial: string | null): HostServices {
  const services = {
    denyNonLocalMutation: async (envOverride: string) => {
      expect(envOverride).toBe(REMOTE_BRIDLE_ENV);
      return denial;
    },
  };
  return services as HostServices;
}

const origRemote = process.env[REMOTE_BRIDLE_ENV];
const tempDirs: string[] = [];

beforeEach(() => {
  delete process.env[REMOTE_BRIDLE_ENV];
});

afterEach(() => {
  if (origRemote === undefined) delete process.env[REMOTE_BRIDLE_ENV];
  else process.env[REMOTE_BRIDLE_ENV] = origRemote;
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function routes(options: {
  denial?: string | null;
  noHost?: boolean;
  installed?: boolean;
  spawn?: SpawnBridle;
  dataDir?: string;
}) {
  const fake = fakeBridle();
  return createBridleRoutes({
    dataDir: options.dataDir,
    getHost: () => (options.noHost ? null : host(options.denial ?? null)),
    resolveBinary: () =>
      options.installed === false ? null : "/usr/local/bin/bridle",
    spawn: options.spawn ?? fake.spawn,
  });
}

async function call(
  app: ReturnType<typeof createBridleRoutes>,
  method: string,
  path: string,
  body?: unknown,
) {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    json: (await response.json()) as Record<string, unknown>,
  };
}

describe("remote-change gate (BOFF-25866)", () => {
  it("runs a profile switch when the agent's gate allows it", async () => {
    const fake = fakeBridle({
      "profile switch claude work": { stdout: "Switched to profile: work" },
    });
    const app = routes({ denial: null, spawn: fake.spawn });
    const res = await call(app, "PUT", "/profiles/claude/work/switch");
    expect(res.status).toBe(200);
    expect(res.json.message).toBe("Switched to profile: work");
    expect(fake.calls[0]?.argv).toEqual([
      "/usr/local/bin/bridle",
      "profile",
      "switch",
      "claude",
      "work",
    ]);
  });

  it("refuses every change with 403 and the terminal command when the gate is off", async () => {
    const fake = fakeBridle();
    const app = routes({ denial: "local-only", spawn: fake.spawn });
    const cases: Array<[string, string, unknown?]> = [
      ["PUT", "/profiles/claude/work/switch"],
      ["POST", "/profiles/claude", { name: "work", fromCurrent: true }],
      ["DELETE", "/profiles/claude/work"],
      ["POST", "/init"],
      ["PUT", "/config/editor", { value: "vim" }],
    ];
    for (const [method, path, body] of cases) {
      const res = await call(app, method, path, body);
      expect(res.status).toBe(403);
      expect(res.json.code).toBe(REMOTE_BRIDLE_DENIED);
      expect(String(res.json.error)).toContain(
        "Allow Bridle changes from VibeControls",
      );
      expect(res.json.configKey).toBe(REMOTE_BRIDLE_CONFIG_KEY);
      expect(String(res.json.command)).toStartWith("bridle ");
    }
    const create = await call(app, "POST", "/profiles/claude", {
      name: "work",
      fromCurrent: true,
    });
    expect(create.json.command).toBe(
      "bridle profile create claude work --from-current",
    );
    const setting = await call(app, "PUT", "/config/editor", {
      value: "secret-editor",
    });
    expect(String(setting.json.command)).not.toContain("secret-editor");
    expect(fake.calls).toHaveLength(0);
  });

  it("lets reads through while the gate is off", async () => {
    const fake = fakeBridle({
      "profile list claude -o json": {
        stdout:
          '[{"name":"default","harness_id":"claude-code","is_active":true}]',
      },
    });
    const app = routes({ denial: "local-only", spawn: fake.spawn });
    const res = await call(app, "GET", "/profiles/claude");
    expect(res.status).toBe(200);
    expect(res.json.profiles).toEqual([
      { name: "default", harness_id: "claude-code", is_active: true },
    ]);
  });

  it("fails closed without host services unless the process override is set", async () => {
    expect(await denyRemoteBridleChange(null, {})).toContain("vibe update");
    expect(
      await denyRemoteBridleChange(null, { [REMOTE_BRIDLE_ENV]: "1" }),
    ).toBeNull();
    expect(
      await denyRemoteBridleChange({}, { [REMOTE_BRIDLE_ENV]: "true" }),
    ).toContain("Allow Bridle changes");
    const app = routes({ noHost: true });
    expect((await call(app, "POST", "/init")).status).toBe(403);
  });

  it("reports in the overview whether this caller may change things", async () => {
    const allowed = await call(routes({ denial: null }), "GET", "/overview");
    const refused = await call(routes({ denial: "nope" }), "GET", "/overview");
    expect(allowed.json.remoteChangesAllowed).toBe(true);
    expect(refused.json.remoteChangesAllowed).toBe(false);
    expect(refused.json.remoteConfigKey).toBe(REMOTE_BRIDLE_CONFIG_KEY);
  });
});

describe("input validation", () => {
  it("refuses unknown harnesses and flag-like profile names before spawning", async () => {
    const fake = fakeBridle();
    const app = routes({ spawn: fake.spawn });
    const badHarness = await call(app, "GET", "/profiles/bogus");
    expect(badHarness.status).toBe(400);
    expect(badHarness.json.code).toBe("BRIDLE_INVALID_INPUT");
    expect(String(badHarness.json.error)).toContain("claude, opencode");
    const flagName = await call(app, "POST", "/profiles/claude", {
      name: "--force",
    });
    expect(flagName.status).toBe(400);
    const badOther = await call(
      app,
      "GET",
      "/profiles/claude/work/diff?other=-x",
    );
    expect(badOther.status).toBe(400);
    const badKey = await call(app, "GET", "/config/..%2Fetc");
    expect(badKey.status).toBe(400);
    const badValue = await call(app, "PUT", "/config/editor", { value: "-o" });
    expect(badValue.status).toBe(400);
    expect(fake.calls).toHaveLength(0);
  });

  it("accepts the long harness ids Bridle prints", async () => {
    const fake = fakeBridle({
      "profile list claude-code -o json": { stdout: "[]" },
    });
    const res = await call(
      routes({ spawn: fake.spawn }),
      "GET",
      "/profiles/claude-code",
    );
    expect(res.status).toBe(200);
  });

  it("checks install sources", () => {
    expect(assertInstallSource(" owner/repo ")).toBe("owner/repo");
    expect(
      assertInstallSource("https://github.com/owner/repo/tree/main/skills"),
    ).toContain("github.com");
    expect(() =>
      assertInstallSource("https://evil.example/owner/repo"),
    ).toThrow();
    expect(() => assertInstallSource("owner/../repo")).toThrow();
    expect(() => assertInstallSource("--force")).toThrow();
  });
});

describe("Bridle answers", () => {
  it("answers 409 with an install command when Bridle is missing", async () => {
    const app = routes({ installed: false });
    const status = await call(app, "GET", "/status");
    expect(status.status).toBe(409);
    expect(status.json.code).toBe("BRIDLE_NOT_INSTALLED");
    expect(typeof status.json.installCommand).toBe("string");
    const overview = await call(app, "GET", "/overview");
    expect(overview.status).toBe(200);
    expect(overview.json.installed).toBe(false);
    expect(typeof overview.json.canDownload).toBe("boolean");
    const health = await call(app, "GET", "/health");
    expect(health.json).toMatchObject({ ok: false, installed: false });
  });

  it("answers 422 with Bridle's own sentence when a command fails", async () => {
    const fake = fakeBridle({
      "profile show claude nope -o json": {
        exitCode: 1,
        stderr:
          "Error: \n   0: \u001b[91mprofile not found: nope\u001b[0m\n\nLocation:\n   src/main.rs:61\n\nBacktrace omitted. Run with RUST_BACKTRACE=1 environment variable to display it.",
      },
    });
    const res = await call(
      routes({ spawn: fake.spawn }),
      "GET",
      "/profiles/claude/nope",
    );
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({
      code: "BRIDLE_COMMAND_FAILED",
      error: "profile not found: nope.",
    });
  });

  it("puts version and status in the overview", async () => {
    const fake = fakeBridle({
      "--version": { stdout: "bridle 0.2.9\n" },
      "status -o json": { stdout: '{"harnesses":[],"active_profiles":[]}' },
    });
    const res = await call(routes({ spawn: fake.spawn }), "GET", "/overview");
    expect(res.json).toMatchObject({
      installed: true,
      version: "0.2.9",
      status: { harnesses: [], active_profiles: [] },
      statusError: null,
    });
    const health = await call(routes({ spawn: fake.spawn }), "GET", "/health");
    expect(health.json).toEqual({
      ok: true,
      installed: true,
      version: "0.2.9",
    });
  });

  it("never spawns the interactive install and returns the command instead", async () => {
    const fake = fakeBridle();
    const res = await call(routes({ spawn: fake.spawn }), "POST", "/install", {
      source: "owner/repo",
      force: true,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "BRIDLE_NEEDS_TERMINAL",
      command: "bridle install owner/repo --force",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("keeps the harness config folders where Bridle looks for them", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "bridle-env-"));
    tempDirs.push(dataDir);
    const env = resolveBridleEnv(dataDir, {
      HOME: "/home/x",
      XDG_CONFIG_HOME: "/home/x/.config",
    });
    expect(env.BRIDLE_CONFIG_DIR).toBe(join(dataDir, "bridle"));
    expect(env.XDG_CONFIG_HOME).toBe("/home/x/.config");
    expect(env.NO_COLOR).toBe("1");
    expect(statSync(join(dataDir, "bridle")).mode & 0o777).toBe(0o700);
    expect(resolveBridleEnv(undefined, {}).BRIDLE_CONFIG_DIR).toBeUndefined();
  });

  it("points terminal commands at the profile's Bridle store", async () => {
    expect(terminalPrefix(undefined)).toBe("");
    expect(terminalPrefix("/data/p", "linux")).toBe(
      "BRIDLE_CONFIG_DIR='/data/p/bridle' ",
    );
    expect(terminalPrefix("/data/it's", "darwin")).toBe(
      "BRIDLE_CONFIG_DIR='/data/it'\\''s/bridle' ",
    );
    expect(terminalPrefix("C:/Users/a b", "win32")).toBe(
      "$env:BRIDLE_CONFIG_DIR='C:/Users/a b/bridle'; ",
    );
    const dataDir = mkdtempSync(join(tmpdir(), "bridle-cmd-"));
    tempDirs.push(dataDir);
    const app = createBridleRoutes({
      dataDir,
      platform: "linux",
      getHost: () => host("local-only"),
      resolveBinary: () => "/usr/local/bin/bridle",
      spawn: fakeBridle().spawn,
    });
    const denied = await call(app, "PUT", "/profiles/claude/work/switch");
    expect(denied.json.command).toBe(
      `BRIDLE_CONFIG_DIR='${join(dataDir, "bridle")}' bridle profile switch claude work`,
    );
    const install = await call(app, "POST", "/install", {
      source: "owner/repo",
    });
    expect(String(install.json.command)).toEndWith("bridle install owner/repo");
    const overview = await call(app, "GET", "/overview");
    expect(overview.json.commandPrefix).toBe(
      `BRIDLE_CONFIG_DIR='${join(dataDir, "bridle")}' `,
    );
  });

  it("cleans colour-eyre reports", () => {
    expect(
      cleanBridleError(
        "Error: \n   0: \u001b[91munknown harness: bogus\n      Valid options: claude-code, opencode\u001b[0m\n\nLocation:\n   src/main.rs:35",
      ),
    ).toBe("unknown harness: bogus Valid options: claude-code, opencode.");
    expect(cleanBridleError("\n\n")).toBe("Bridle failed without a message.");
    expect(cleanBridleError("Error: it broke!")).toBe("it broke!");
    // Bridle's interactive "Press 'r'" hint means nothing in the web app.
    expect(
      cleanBridleError(
        "Error: Harness is not installed/configured: Claude Code binary not found\nProfiles are disabled until installed. Press 'r' to refresh after installation.\nharness not installed",
      ),
    ).toBe(
      "Harness is not installed/configured: Claude Code binary not found Profiles are disabled until installed. harness not installed.",
    );
    expect(cleanBridleError("Press 'r' to refresh after installation.")).toBe(
      "Bridle failed without a message.",
    );
  });
});
