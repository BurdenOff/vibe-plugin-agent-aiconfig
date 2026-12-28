/**
 * Prerequisite protocol helpers for `@vibecontrols/vibe-plugin-agent-aiconfig` (BOFF-33917).
 *
 * Implements `<apiPrefix>/prereqs/{status,install,uninstall}` for the `bridle`
 * CLI so the agent reports unsatisfied status with clear, actionable install
 * instructions instead of `noProtocol/satisfied` when `bridle` is missing.
 */
import { existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Elysia } from "elysia";
import {
  cachedBinaryPath,
  currentPlatform,
  installBinary,
  resolveBinary,
  type BinaryDownload,
  type InstallBinarySpec,
  type ToolPlatform,
} from "@vibecontrols/plugin-sdk/install";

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
  kind: "binary",
  requiresSudo: false,
  description:
    "Bridle CLI for cross-harness AI configuration management (downloaded by `vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig install` on Windows; elsewhere `brew install neiii/bridle/bridle`, the Bridle installer script or `cargo install bridle`, see https://github.com/neiii/bridle)",
};

/** The Bridle release the plugin downloads and points people at. */
export const BRIDLE_VERSION = "0.2.9";

const BRIDLE_RELEASE = `https://github.com/neiii/bridle/releases/download/v${BRIDLE_VERSION}`;

/**
 * Prebuilt Bridle releases the plugin downloads itself, checksum-verified,
 * into the agent's tools folder (BOFF-33917: on Windows there was no install
 * path at all). Only the Windows build is a zip; the Linux and macOS builds
 * are .tar.xz archives, which the SDK installer does not unpack, so those
 * platforms use Homebrew, the Bridle installer script or cargo.
 */
export const BRIDLE_DOWNLOADS: Partial<Record<ToolPlatform, BinaryDownload>> = {
  "win32-x64": {
    url: `${BRIDLE_RELEASE}/bridle-x86_64-pc-windows-msvc.zip`,
    sha256: "eee079932dea9a357794cb8187507c85c23d780cac7ae6096c1c38472aac150f",
    archive: "zip",
    binaryWithinArchive: "bridle.exe",
  },
};

function defaultWhich(bin: string): string | null {
  if (typeof Bun !== "undefined" && typeof Bun.which === "function") {
    return Bun.which(bin, { PATH: process.env["PATH"] });
  }
  return null;
}

/**
 * Places the Bridle installers put the binary that are often not on the
 * agent's PATH: the agent keeps the PATH it started with, so a Bridle that the
 * person installs afterwards with the installer script or `cargo install`
 * (both write to `$CARGO_HOME/bin`, default `~/.cargo/bin`) or with Homebrew
 * would stay invisible until the agent restarts (BOFF-25866, seen on Linux).
 */
export function bridleInstallDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string[] {
  const cargoHome = env["CARGO_HOME"]?.trim() || join(home, ".cargo");
  const dirs = [join(cargoHome, "bin")];
  if (platform === "win32") return dirs;
  dirs.push(join(home, ".local", "bin"));
  if (platform === "darwin") {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin");
  } else {
    dirs.push("/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin");
  }
  return dirs;
}

/**
 * Resolve the `bridle` binary from `BRIDLE_BIN` / `BRIDLE_PATH`, the agent
 * binary cache or `PATH`, then the installers' usual folders
 * ({@link bridleInstallDirs}). Returns the absolute path, or `null` when absent.
 */
export function resolveBridleBinary(
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
  sdkResolve: (name: string) => string | null = (name) => resolveBinary(name),
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string | null {
  for (const key of ["BRIDLE_BIN", "BRIDLE_PATH"] as const) {
    const candidate = env[key]?.trim();
    if (candidate && fileExists(candidate)) {
      return candidate;
    }
  }
  const resolved = sdkResolve("bridle");
  if (resolved) return resolved;
  const exe = platform === "win32" ? "bridle.exe" : "bridle";
  for (const dir of bridleInstallDirs(env, platform, home)) {
    const candidate = join(dir, exe);
    if (fileExists(candidate)) return candidate;
  }
  return null;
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
  if (platform === "win32") {
    return `powershell -ExecutionPolicy Bypass -c "irm ${BRIDLE_RELEASE}/bridle-installer.ps1 | iex"`;
  }
  return `curl --proto '=https' --tlsv1.2 -LsSf ${BRIDLE_RELEASE}/bridle-installer.sh | sh`;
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
    `Linux/macOS installer: \`curl --proto '=https' --tlsv1.2 -LsSf ${BRIDLE_RELEASE}/bridle-installer.sh | sh\`; ` +
    "all platforms with Rust/Cargo: `cargo install bridle`; " +
    "source & releases: https://github.com/neiii/bridle), " +
    "or set BRIDLE_BIN to the full path of the bridle binary, " +
    "then check again with `vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig status`."
  );
}

export interface BridlePrereqsOptions {
  resolveBinary?: () => string | null;
  detectInstallCommand?: () => string;
  /** Downloads Bridle into the tools folder; the SDK installer by default. */
  installBridle?: (spec: InstallBinarySpec) => Promise<string>;
  /** The platform the download manifest is read for (tests). */
  platform?: ToolPlatform;
  /**
   * Removes the Bridle the plugin downloaded (its folder in the agent's
   * tools cache). Never touches BRIDLE_BIN or a Bridle on PATH.
   */
  removeDownloadedBridle?: () => void;
}

/**
 * Mount `/prereqs/{status,install,uninstall}` under `/api/bridle`.
 */
export function createBridlePrereqsRoutes(options: BridlePrereqsOptions = {}) {
  const resolveBin = options.resolveBinary ?? (() => resolveBridleBinary());
  const detectCmd =
    options.detectInstallCommand ?? (() => detectBridleInstallCommand());
  const install = options.installBridle ?? installBinary;
  const platform = options.platform ?? currentPlatform();
  // `vibe nuke` calls /uninstall after the agent installed bridle here: only
  // the copy in the agent's tools folder is the plugin's to remove.
  const removeDownloaded =
    options.removeDownloadedBridle ??
    (() =>
      rmSync(dirname(cachedBinaryPath("bridle")), {
        recursive: true,
        force: true,
      }));

  return new Elysia({ prefix: "/prereqs" })
    .get("/status", (): PrereqStatusResponse => {
      const bin = resolveBin();
      if (bin) {
        return { satisfied: true, missing: [] };
      }
      const command = detectCmd();
      const description = BRIDLE_DOWNLOADS[platform]
        ? `Run \`vibe plugin prereqs @vibecontrols/vibe-plugin-agent-aiconfig install\` to download Bridle ${BRIDLE_VERSION}, or: ${formatBridleInstallMessage(command)}`
        : formatBridleInstallMessage(command);
      return {
        satisfied: false,
        missing: [
          {
            ...BRIDLE_PREREQ,
            description,
            detected: "bridle binary not found on PATH",
          },
        ],
      };
    })
    .post("/install", async (): Promise<PrereqInstallResponse> => {
      const bin = resolveBin();
      if (bin) {
        return { ok: true, installed: [], pendingSudo: [], errors: [] };
      }
      let reason = `bridle ${BRIDLE_VERSION} has no prebuilt download for ${platform} that the agent can unpack`;
      if (BRIDLE_DOWNLOADS[platform]) {
        try {
          await install({
            name: "bridle",
            downloads: BRIDLE_DOWNLOADS,
            platform,
            versionArgs: ["--version"],
            versionMatcher: "\\d+\\.\\d+",
          });
          return {
            ok: true,
            installed: ["bridle"],
            pendingSudo: [],
            errors: [],
          };
        } catch (err) {
          reason = `bridle auto-download failed: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      const command = detectCmd();
      const message = formatBridleInstallMessage(command, reason);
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
    .post("/uninstall", () => {
      try {
        removeDownloaded();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          errors: [
            {
              name: BRIDLE_PREREQ.name,
              message: `Could not remove the downloaded bridle: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
    });
}
