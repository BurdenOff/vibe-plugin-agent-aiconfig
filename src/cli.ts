/**
 * Runs the `bridle` CLI for the plugin's routes.
 *
 * Bridle prints its errors through color-eyre: ANSI colours, a numbered
 * report, a source location and a backtrace hint. {@link cleanBridleError}
 * keeps only the sentences a person can act on ("unknown harness: x. Valid
 * options: ...") so the web app can show them as they are.
 */
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  detectBridleInstallCommand,
  formatBridleInstallMessage,
  resolveBridleBinary,
} from "./prereqs.js";

export interface BridleResult {
  ok: boolean;
  /** Stdout on success; the cleaned error text on failure. */
  output: string;
  /** Parsed stdout when JSON output was asked for and parsed. */
  parsed?: unknown;
  /** True when the bridle binary could not be found. */
  missing?: boolean;
}

export type SpawnBridle = (
  argv: string[],
  env: Record<string, string | undefined>,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

// ESC [ ... final byte: colour and cursor sequences color-eyre prints.
const ANSI_RE = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

/** Strip colour codes and color-eyre boilerplate from a Bridle error. */
export function cleanBridleError(raw: string): string {
  const lines = raw
    .replace(ANSI_RE, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const line of lines) {
    if (/^Location:/i.test(line)) break;
    if (/^Error:\s*$/i.test(line)) continue;
    if (
      /^Backtrace omitted/i.test(line) ||
      /^Run with RUST_BACKTRACE/i.test(line)
    ) {
      continue;
    }
    // Bridle's interactive screen hint; the web app has its own Refresh.
    const cleaned = line
      .replace(/\s*Press '[^']+' to refresh after installation\.?/i, "")
      .trim();
    if (!cleaned) continue;
    kept.push(cleaned.replace(/^Error:\s*/i, "").replace(/^\d+:\s*/, ""));
  }
  const text = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!text) return "Bridle failed without a message.";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * Environment for a Bridle run. With a profile data dir, Bridle keeps its own
 * profiles and settings under `<dataDir>/bridle` (BOFF-17650), but it still
 * reads every harness's real config (`~/.claude`, `~/.config/opencode`, ...):
 * only BRIDLE_CONFIG_DIR moves, never XDG_CONFIG_HOME, which Bridle also uses
 * to find OpenCode, Goose, Crush and Copilot CLI (BOFF-25866).
 */
export function resolveBridleEnv(
  dataDir?: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...baseEnv,
    NO_COLOR: "1",
  };
  const trimmed = dataDir?.trim();
  if (!trimmed) return env;

  const bridleConfigDir =
    bridleConfigDirFor(trimmed) ?? join(trimmed, "bridle");
  mkdirSync(bridleConfigDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(bridleConfigDir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
  return { ...env, BRIDLE_CONFIG_DIR: bridleConfigDir };
}

/** Where Bridle keeps its profiles for a plugin data dir, or undefined. */
export function bridleConfigDirFor(dataDir?: string): string | undefined {
  const trimmed = dataDir?.trim();
  return trimmed ? join(trimmed, "bridle") : undefined;
}

/**
 * Prefix that points a terminal's `bridle` at the plugin's profile store, so
 * a command the panel hands out acts on the same profiles the panel lists
 * (BOFF-25866). POSIX shells get `BRIDLE_CONFIG_DIR='…' `, Windows
 * PowerShell `$env:BRIDLE_CONFIG_DIR='…'; `. Empty without a data dir.
 */
export function terminalPrefix(
  dataDir?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const dir = bridleConfigDirFor(dataDir);
  if (!dir) return "";
  const quoted = `'${dir.replace(/'/g, platform === "win32" ? "''" : "'\\''")}'`;
  return platform === "win32"
    ? `$env:BRIDLE_CONFIG_DIR=${quoted}; `
    : `BRIDLE_CONFIG_DIR=${quoted} `;
}

const defaultSpawn: SpawnBridle = async (argv, env) => {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    timeout: 30_000,
    env,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

export interface RunBridleOptions {
  jsonOutput?: boolean;
  dataDir?: string;
  resolveBinary?: () => string | null;
  spawn?: SpawnBridle;
}

export async function runBridle(
  args: string[],
  options: RunBridleOptions = {},
): Promise<BridleResult> {
  const jsonOutput = options.jsonOutput ?? true;
  const bridleBin = (options.resolveBinary ?? (() => resolveBridleBinary()))();
  if (!bridleBin) {
    return {
      ok: false,
      missing: true,
      output: formatBridleInstallMessage(
        detectBridleInstallCommand(),
        "Bridle is not installed on this agent's machine",
      ),
    };
  }

  const fullArgs = [...args];
  if (jsonOutput) fullArgs.push("-o", "json");

  try {
    const { exitCode, stdout, stderr } = await (options.spawn ?? defaultSpawn)(
      [bridleBin, ...fullArgs],
      resolveBridleEnv(options.dataDir),
    );
    if (exitCode !== 0) {
      return {
        ok: false,
        output: cleanBridleError(
          stderr.trim() || stdout.trim() || `Exit code ${exitCode}`,
        ),
      };
    }
    const output = stdout.replace(ANSI_RE, "").trim();
    if (jsonOutput) {
      try {
        return { ok: true, output, parsed: JSON.parse(output) };
      } catch {
        return { ok: true, output };
      }
    }
    return { ok: true, output };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : "Failed to run bridle",
    };
  }
}
