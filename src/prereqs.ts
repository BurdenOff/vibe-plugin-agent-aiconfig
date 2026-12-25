/**
 * Prerequisite protocol helpers for `@vibecontrols/vibe-plugin-agent-aiconfig` (BOFF-33917).
 *
 * Implements `<apiPrefix>/prereqs/{status,install,uninstall}` for the `bridle`
 * CLI so the agent reports unsatisfied status with clear, actionable install
 * instructions instead of `noProtocol/satisfied` when `bridle` is missing.
 */
import { existsSync } from "node:fs";
import { Elysia } from "elysia";
import { resolveBinary } from "@vibecontrols/plugin-sdk/install";

export interface BridlePrerequisite {
  name: string;
  kind: "binary" | "npm" | "pip" | "cargo" | "manual";
  requiresSudo: boolean;
  description?: string;
}

export interface PrereqStatusResponse {
  satisfied: boolean;
  missing: Array<BridlePrerequisite & { detected?: string }>;
}

export interface PrereqInstallResponse {
  ok: boolean;
  installed: string[];
  pendingSudo: Array<{ name: string; command: string; reason: string }>;
  errors: Array<{ name: string; message: string }>;
}

export const BRIDLE_PREREQ: BridlePrerequisite = {
  name: "bridle",
  kind: "cargo",
  requiresSudo: false,
  description:
    "Bridle CLI for cross-harness AI configuration management (install via `brew install neiii/bridle/bridle` or `cargo install bridle`, see https://github.com/neiii/bridle)",
};

function defaultWhich(bin: string): string | null {
  if (typeof Bun !== "undefined" && typeof Bun.which === "function") {
    return Bun.which(bin, { PATH: process.env["PATH"] });
  }
  return null;
}

/**
 * Resolve the `bridle` binary from `BRIDLE_BIN` / `BRIDLE_PATH`, the agent
 * binary cache, or `PATH`. Returns the absolute path, or `null` when absent.
 */
export function resolveBridleBinary(
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
  sdkResolve: (name: string) => string | null = (name) => resolveBinary(name),
): string | null {
  for (const key of ["BRIDLE_BIN", "BRIDLE_PATH"] as const) {
    const candidate = env[key]?.trim();
    if (candidate && fileExists(candidate)) {
      return candidate;
    }
  }
  return sdkResolve("bridle");
}

/**
 * Choose the best manual install command for `bridle` based on platform and
 * available package managers.
 */
export function detectBridleInstallCommand(
  platform: NodeJS.Platform = process.platform,
  which: (bin: string) => string | null = defaultWhich,
): string {
  if (platform !== "win32" && which("brew")) {
    return "brew install neiii/bridle/bridle";
  }
  if (which("cargo")) {
    return "cargo install bridle";
  }
  if (platform === "darwin") {
    return "brew install neiii/bridle/bridle";
  }
  return "cargo install bridle";
}

/**
 * Build a clear, actionable install message when the `bridle` CLI is missing.
 */
export function formatBridleInstallMessage(
  primaryCommand: string = detectBridleInstallCommand(),
  reason?: string,
): string {
  const prefix = reason ? `${reason}. ` : "";
  return (
    `${prefix}Install Bridle with \`${primaryCommand}\` ` +
    "(macOS/Linux with Homebrew: `brew install neiii/bridle/bridle`; " +
    "all platforms with Rust/Cargo: `cargo install bridle`; " +
    "source & releases: https://github.com/neiii/bridle), " +
    "or set BRIDLE_BIN to the full path of the bridle binary."
  );
}

export interface BridlePrereqsOptions {
  resolveBinary?: () => string | null;
  detectInstallCommand?: () => string;
}

/**
 * Mount `/prereqs/{status,install,uninstall}` under `/api/bridle`.
 */
export function createBridlePrereqsRoutes(options: BridlePrereqsOptions = {}) {
  const resolveBin = options.resolveBinary ?? (() => resolveBridleBinary());
  const detectCmd =
    options.detectInstallCommand ?? (() => detectBridleInstallCommand());

  return new Elysia({ prefix: "/prereqs" })
    .get("/status", (): PrereqStatusResponse => {
      const bin = resolveBin();
      if (bin) {
        return { satisfied: true, missing: [] };
      }
      const command = detectCmd();
      return {
        satisfied: false,
        missing: [
          {
            ...BRIDLE_PREREQ,
            description: formatBridleInstallMessage(command),
            detected: "bridle binary not found on PATH",
          },
        ],
      };
    })
    .post("/install", (): PrereqInstallResponse => {
      const bin = resolveBin();
      if (bin) {
        return { ok: true, installed: [], pendingSudo: [], errors: [] };
      }
      const command = detectCmd();
      const message = formatBridleInstallMessage(
        command,
        "bridle cannot be auto-downloaded because no prebuilt binary archive is configured",
      );
      return {
        ok: false,
        installed: [],
        pendingSudo: [
          {
            name: BRIDLE_PREREQ.name,
            command,
            reason: message,
          },
        ],
        errors: [
          {
            name: BRIDLE_PREREQ.name,
            message,
          },
        ],
      };
    })
    .post("/uninstall", () => ({ ok: true }));
}
