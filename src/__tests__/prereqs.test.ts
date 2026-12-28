import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Elysia } from "elysia";

import type { InstallBinarySpec } from "@vibecontrols/plugin-sdk/install";

import {
  BRIDLE_DOWNLOADS,
  BRIDLE_PREREQ,
  BRIDLE_VERSION,
  createBridlePrereqsRoutes,
  createPlugin,
  bridleInstallDirs,
  detectBridleInstallCommand,
  formatBridleInstallMessage,
  resolveBridleBinary,
  type PrereqInstallResponse,
  type PrereqStatusResponse,
} from "../index.js";

const tempDirs: string[] = [];
const originalPath = process.env["PATH"];
const originalBridleBin = process.env["BRIDLE_BIN"];
const originalBridlePath = process.env["BRIDLE_PATH"];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (originalPath === undefined) delete process.env["PATH"];
  else process.env["PATH"] = originalPath;
  if (originalBridleBin === undefined) delete process.env["BRIDLE_BIN"];
  else process.env["BRIDLE_BIN"] = originalBridleBin;
  if (originalBridlePath === undefined) delete process.env["BRIDLE_PATH"];
  else process.env["BRIDLE_PATH"] = originalBridlePath;

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("bridle prerequisites (BOFF-33917)", () => {
  test("plugin declares apiPrefix and bridle prerequisite", () => {
    const dataDir = makeTempDir("bridle-meta-");
    const plugin = createPlugin({ name: "default", dataDir }) as ReturnType<
      typeof createPlugin
    > & { prerequisites?: unknown[] };
    expect(plugin.apiPrefix).toBe("/api/bridle");
    expect(plugin.prerequisites).toEqual([BRIDLE_PREREQ]);
  });

  test("mounted plugin routes report unsatisfied on /prereqs/status when bridle is missing from PATH", async () => {
    const dataDir = makeTempDir("bridle-missing-");
    const emptyBin = makeTempDir("bridle-empty-bin-");
    process.env["PATH"] = emptyBin;
    delete process.env["BRIDLE_BIN"];
    delete process.env["BRIDLE_PATH"];

    const plugin = createPlugin({ name: "default", dataDir });
    const routes = plugin.createRoutes?.();
    if (!(routes instanceof Elysia)) {
      throw new Error("createRoutes must return an Elysia instance");
    }
    const app = new Elysia({ prefix: plugin.apiPrefix }).use(routes);

    const statusRes = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/status"),
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as PrereqStatusResponse;
    expect(statusBody.satisfied).toBe(false);
    expect(statusBody.missing).toHaveLength(1);
    expect(statusBody.missing[0]?.name).toBe("bridle");
    expect(statusBody.missing[0]?.description).toContain(
      "brew install neiii/bridle/bridle",
    );
    expect(statusBody.missing[0]?.description).toContain(
      "cargo install bridle",
    );

    const installRes = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/install", {
        method: "POST",
      }),
    );
    expect(installRes.status).toBe(200);
    const installBody = (await installRes.json()) as PrereqInstallResponse;
    expect(installBody.ok).toBe(false);
    expect(installBody.installed).toEqual([]);
    expect(installBody.pendingSudo).toHaveLength(1);
    expect(installBody.pendingSudo[0]?.name).toBe("bridle");
    expect(installBody.pendingSudo[0]?.command).toMatch(
      /^(brew install neiii\/bridle\/bridle|cargo install bridle|curl .*\/bridle-installer\.sh \| sh)$/,
    );
    expect(installBody.errors).toHaveLength(1);
    expect(installBody.errors[0]?.name).toBe("bridle");
    expect(installBody.errors[0]?.message).toContain("cargo install bridle");

    const healthRes = await app.handle(
      new Request("http://agent.local/api/bridle/health"),
    );
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      ok: boolean;
      message?: string;
    };
    expect(healthBody.ok).toBe(false);
    expect(healthBody.message).toContain("cargo install bridle");
  });

  test("mounted plugin routes report satisfied when bridle is available via BRIDLE_BIN", async () => {
    const dataDir = makeTempDir("bridle-present-");
    const binDir = makeTempDir("bridle-bin-");
    const shimPath = join(binDir, "bridle");
    writeFileSync(shimPath, "#!/bin/sh\necho 'bridle 0.4.0'\n");
    chmodSync(shimPath, 0o755);
    process.env["BRIDLE_BIN"] = shimPath;

    const plugin = createPlugin({ name: "default", dataDir });
    const routes = plugin.createRoutes?.();
    if (!(routes instanceof Elysia)) {
      throw new Error("createRoutes must return an Elysia instance");
    }
    const app = new Elysia({ prefix: plugin.apiPrefix }).use(routes);

    const statusRes = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/status"),
    );
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ satisfied: true, missing: [] });

    const installRes = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/install", {
        method: "POST",
      }),
    );
    expect(installRes.status).toBe(200);
    expect(await installRes.json()).toEqual({
      ok: true,
      installed: [],
      pendingSudo: [],
      errors: [],
    });

    // Uninstall is covered with an injected remover below: through the real
    // plugin it would delete the tools cache of the machine running tests.
  });

  test("detectBridleInstallCommand picks brew, cargo, or platform default", () => {
    expect(
      detectBridleInstallCommand("darwin", (b) =>
        b === "brew" ? "/opt/homebrew/bin/brew" : null,
      ),
    ).toBe("brew install neiii/bridle/bridle");
    expect(
      detectBridleInstallCommand("linux", (b) =>
        b === "cargo" ? "/usr/bin/cargo" : null,
      ),
    ).toBe("cargo install bridle");
    expect(
      detectBridleInstallCommand("win32", (b) =>
        b === "brew" ? "/usr/bin/brew" : null,
      ),
    ).toBe(
      `powershell -ExecutionPolicy Bypass -c "irm https://github.com/neiii/bridle/releases/download/v${BRIDLE_VERSION}/bridle-installer.ps1 | iex"`,
    );
    expect(
      detectBridleInstallCommand("win32", (b) =>
        b === "cargo" ? "C:\\cargo.exe" : null,
      ),
    ).toBe("cargo install bridle");
    expect(detectBridleInstallCommand("linux", () => null)).toBe(
      `curl --proto '=https' --tlsv1.2 -LsSf https://github.com/neiii/bridle/releases/download/v${BRIDLE_VERSION}/bridle-installer.sh | sh`,
    );
    expect(detectBridleInstallCommand("darwin", () => null)).toBe(
      "brew install neiii/bridle/bridle",
    );
  });

  test("resolveBridleBinary checks BRIDLE_BIN, BRIDLE_PATH, then SDK resolver", () => {
    expect(
      resolveBridleBinary(
        { BRIDLE_BIN: "/custom/bridle" },
        (p) => p === "/custom/bridle",
        () => null,
      ),
    ).toBe("/custom/bridle");
    expect(
      resolveBridleBinary(
        { BRIDLE_PATH: "/alt/bridle" },
        (p) => p === "/alt/bridle",
        () => null,
      ),
    ).toBe("/alt/bridle");
    expect(
      resolveBridleBinary(
        {},
        () => false,
        () => "/usr/local/bin/bridle",
      ),
    ).toBe("/usr/local/bin/bridle");
    expect(
      resolveBridleBinary(
        {},
        () => false,
        () => null,
      ),
    ).toBeNull();
  });

  test("resolveBridleBinary finds a Bridle the installer put outside the agent's PATH", () => {
    // The installer script and cargo write to ~/.cargo/bin, which the agent's
    // PATH does not have until it restarts (BOFF-25866, seen on Linux).
    expect(
      resolveBridleBinary(
        {},
        (p) => p === "/home/dev/.cargo/bin/bridle",
        () => null,
        "linux",
        "/home/dev",
      ),
    ).toBe("/home/dev/.cargo/bin/bridle");
    expect(
      resolveBridleBinary(
        { CARGO_HOME: "/opt/cargo" },
        (p) => p === "/opt/cargo/bin/bridle",
        () => null,
        "linux",
        "/home/dev",
      ),
    ).toBe("/opt/cargo/bin/bridle");
    expect(
      resolveBridleBinary(
        {},
        (p) => p === "/opt/homebrew/bin/bridle",
        () => null,
        "darwin",
        "/Users/dev",
      ),
    ).toBe("/opt/homebrew/bin/bridle");
    expect(
      resolveBridleBinary(
        {},
        (p) => p === join("C:\\Users\\dev", ".cargo", "bin", "bridle.exe"),
        () => null,
        "win32",
        "C:\\Users\\dev",
      ),
    ).toBe(join("C:\\Users\\dev", ".cargo", "bin", "bridle.exe"));
    // PATH (the SDK resolver) still wins over the fallback folders.
    expect(
      resolveBridleBinary(
        {},
        () => true,
        () => "/usr/bin/bridle",
        "linux",
        "/home/dev",
      ),
    ).toBe("/usr/bin/bridle");
  });

  test("bridleInstallDirs lists the installers' folders per platform", () => {
    expect(bridleInstallDirs({}, "linux", "/home/dev")).toEqual([
      "/home/dev/.cargo/bin",
      "/home/dev/.local/bin",
      "/home/linuxbrew/.linuxbrew/bin",
      "/usr/local/bin",
    ]);
    expect(bridleInstallDirs({}, "darwin", "/Users/dev")).toEqual([
      "/Users/dev/.cargo/bin",
      "/Users/dev/.local/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ]);
    expect(
      bridleInstallDirs({ CARGO_HOME: "D:\\cargo" }, "win32", "C:\\Users\\dev"),
    ).toEqual([join("D:\\cargo", "bin")]);
  });

  test("createBridlePrereqsRoutes supports injected resolver and install command", async () => {
    const app = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        detectInstallCommand: () => "brew install neiii/bridle/bridle",
      }),
    );
    const res = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/install", {
        method: "POST",
      }),
    );
    const body = (await res.json()) as PrereqInstallResponse;
    expect(body.ok).toBe(false);
    expect(body.pendingSudo[0]?.command).toBe(
      "brew install neiii/bridle/bridle",
    );
    expect(formatBridleInstallMessage("cargo install bridle")).toContain(
      "https://github.com/neiii/bridle",
    );
  });

  test("on Windows, install downloads the checksum-pinned Bridle release", async () => {
    const specs: InstallBinarySpec[] = [];
    const app = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        platform: "win32-x64",
        installBridle: async (spec) => {
          specs.push(spec);
          return "C:\\Users\\u\\.boff\\vibecontrols\\tools\\bridle\\bridle.exe";
        },
      }),
    );
    const status = (await (
      await app.handle(
        new Request("http://agent.local/api/bridle/prereqs/status"),
      )
    ).json()) as PrereqStatusResponse;
    expect(status.satisfied).toBe(false);
    expect(status.missing[0]?.description).toContain(
      "vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig install",
    );

    const res = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/install", {
        method: "POST",
      }),
    );
    expect(await res.json()).toEqual({
      ok: true,
      installed: ["bridle"],
      pendingSudo: [],
      errors: [],
    });
    expect(specs).toHaveLength(1);
    expect(specs[0]?.name).toBe("bridle");
    expect(specs[0]?.platform).toBe("win32-x64");
    expect(specs[0]?.downloads).toBe(BRIDLE_DOWNLOADS);
    const win = BRIDLE_DOWNLOADS["win32-x64"];
    expect(win?.url).toBe(
      `https://github.com/neiii/bridle/releases/download/v${BRIDLE_VERSION}/bridle-x86_64-pc-windows-msvc.zip`,
    );
    expect(win?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(win?.binaryWithinArchive).toBe("bridle.exe");
  });

  test("a failed Windows download says why and gives the manual route", async () => {
    const app = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        platform: "win32-x64",
        detectInstallCommand: () => "cargo install bridle",
        installBridle: async () => {
          throw new Error("download failed (503)");
        },
      }),
    );
    const body = (await (
      await app.handle(
        new Request("http://agent.local/api/bridle/prereqs/install", {
          method: "POST",
        }),
      )
    ).json()) as PrereqInstallResponse;
    expect(body.ok).toBe(false);
    expect(body.pendingSudo[0]?.command).toBe("cargo install bridle");
    expect(body.errors[0]?.message).toContain(
      "bridle auto-download failed: download failed (503)",
    );
    expect(body.errors[0]?.message).toContain(
      "vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig status",
    );
  });

  test("where no download is offered, install never tries one", async () => {
    let called = false;
    const app = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        platform: "linux-x64",
        installBridle: async () => {
          called = true;
          return "/never";
        },
      }),
    );
    const body = (await (
      await app.handle(
        new Request("http://agent.local/api/bridle/prereqs/install", {
          method: "POST",
        }),
      )
    ).json()) as PrereqInstallResponse;
    expect(called).toBe(false);
    expect(body.ok).toBe(false);
    expect(body.errors[0]?.message).toContain(
      `bridle ${BRIDLE_VERSION} has no prebuilt download for linux-x64`,
    );
  });

  test("uninstall removes only the downloaded copy and reports a failure", async () => {
    let removed = 0;
    const ok = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        removeDownloadedBridle: () => {
          removed += 1;
        },
      }),
    );
    const okRes = await ok.handle(
      new Request("http://agent.local/api/bridle/prereqs/uninstall", {
        method: "POST",
      }),
    );
    expect(await okRes.json()).toEqual({ ok: true });
    expect(removed).toBe(1);

    const failing = new Elysia({ prefix: "/api/bridle" }).use(
      createBridlePrereqsRoutes({
        resolveBinary: () => null,
        removeDownloadedBridle: () => {
          throw new Error("EBUSY: resource busy or locked");
        },
      }),
    );
    const failRes = await failing.handle(
      new Request("http://agent.local/api/bridle/prereqs/uninstall", {
        method: "POST",
      }),
    );
    expect(await failRes.json()).toEqual({
      ok: false,
      errors: [
        {
          name: "bridle",
          message:
            "Could not remove the downloaded bridle: EBUSY: resource busy or locked",
        },
      ],
    });
  });
});
