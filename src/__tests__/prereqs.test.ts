import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Elysia } from "elysia";

import {
  BRIDLE_PREREQ,
  createBridlePrereqsRoutes,
  createPlugin,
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
      /^(brew install neiii\/bridle\/bridle|cargo install bridle)$/,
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

    const uninstallRes = await app.handle(
      new Request("http://agent.local/api/bridle/prereqs/uninstall", {
        method: "POST",
      }),
    );
    expect(uninstallRes.status).toBe(200);
    expect(await uninstallRes.json()).toEqual({ ok: true });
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
    ).toBe("cargo install bridle");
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
});
