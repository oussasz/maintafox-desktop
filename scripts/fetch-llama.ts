/// <reference types="node" />
/**
 * Fills src-tauri/llama/ with the llama.cpp server bundled in the installer (ADR-006).
 *
 *   pnpm fetch:llama                 # for this machine (win-x64 or linux-x64)
 *   pnpm fetch:llama --target win-x64
 *
 * Only the official GitHub release pinned below is used, and the archive must match its SHA-256.
 * Only llama-server and the libraries it loads are kept (about 50 MB on disk, 19 MB compressed on
 * Windows). The binaries are not committed: src-tauri/llama/ keeps only its README.
 */
import { execFileSync } from "child_process";
import { createHash } from "crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const LLAMA_RELEASE = "b13001";

type Target = {
  asset: string;
  sha256: string;
  /** Keep a file when its base name matches. */
  keep: (name: string) => boolean;
};

const TARGETS: Record<string, Target> = {
  "win-x64": {
    asset: `llama-${LLAMA_RELEASE}-bin-win-cpu-x64.zip`,
    sha256: "c4d922c235249ff53ff3fd9d251b59c066d0b4a9d34dbabb49eb10ecb077025f",
    keep: (n) =>
      [
        "llama-server.exe",
        "llama-server-impl.dll",
        "llama-common.dll",
        "llama.dll",
        "mtmd.dll",
        "ggml.dll",
        "ggml-base.dll",
        "libomp.dll",
        "LICENSE-LLVM-OpenMP",
      ].includes(n) || /^ggml-cpu-[a-z0-9]+\.dll$/.test(n),
  },
  "linux-x64": {
    asset: `llama-${LLAMA_RELEASE}-bin-ubuntu-x64.tar.gz`,
    sha256: "8030e9f4111158b5cdf7e02796689f2376258e6e6f0a63314f7b635ff98f1729",
    keep: (n) =>
      n === "llama-server" ||
      n === "LICENSE" ||
      n === "libllama-server-impl.so" ||
      // Only the soname each library is loaded by (the archive repeats them as symlinks).
      /^lib(llama|llama-common|mtmd|ggml|ggml-base)\.so\.\d+$/.test(n) ||
      /^libggml-cpu-[a-z0-9]+\.so$/.test(n),
  },
};

const LLAMA_LICENSE_URL = `https://raw.githubusercontent.com/ggml-org/llama.cpp/${LLAMA_RELEASE}/LICENSE`;
// The licence text at that tag, checked like the archives (it is shipped with the engine).
const LLAMA_LICENSE_SHA256 = "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d";

function hostTarget(): string {
  if (process.arch !== "x64")
    throw new Error(`No bundled llama.cpp build for ${process.platform}-${process.arch}.`);
  if (process.platform === "win32") return "win-x64";
  if (process.platform === "linux") return "linux-x64";
  throw new Error(`No bundled llama.cpp build for ${process.platform}.`);
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main(): Promise<void> {
  const argIndex = process.argv.indexOf("--target");
  const targetName = argIndex > 0 ? process.argv[argIndex + 1] : hostTarget();
  const target = TARGETS[targetName];
  if (!target)
    throw new Error(`Unknown target ${targetName}. Use one of: ${Object.keys(TARGETS).join(", ")}`);

  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const out = join(root, "src-tauri", "llama");
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}/${target.asset}`;
  console.log(`Downloading ${target.asset}`);
  const archive = await download(url);
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== target.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${target.asset}: expected ${target.sha256}, got ${digest}`,
    );
  }

  const work = mkdtempSync(join(tmpdir(), "maintafox-llama-"));
  try {
    const file = join(work, target.asset);
    writeFileSync(file, archive);
    const unpacked = join(work, "x");
    mkdirSync(unpacked);
    // bsdtar (Windows 10+) reads zip; GNU tar reads the Linux .tar.gz.
    execFileSync("tar", ["-xf", file, "-C", unpacked], { stdio: "inherit" });

    for (const n of readdirSync(out))
      if (n !== "README.md") rmSync(join(out, n), { recursive: true, force: true });
    let bytes = 0;
    let count = 0;
    for (const p of walk(unpacked)) {
      const name = p.split(/[\\/]/).pop() as string;
      if (!target.keep(name)) continue;
      copyFileSync(p, join(out, name));
      bytes += statSync(p).size;
      count += 1;
    }
    const exe = targetName.startsWith("win") ? ".exe" : "";
    const server = `llama-server${exe}`;
    if (!existsSync(join(out, server)))
      throw new Error(`${server} is missing from ${target.asset}`);
    // White label (ADR-006): the process and the file carry our own name. The libraries keep
    // their names because the server loads them by name.
    renameSync(join(out, server), join(out, `maintafox-ai-engine${exe}`));
    if (!existsSync(join(out, "LICENSE"))) {
      const licence = await download(LLAMA_LICENSE_URL);
      const licenceDigest = createHash("sha256").update(licence).digest("hex");
      if (licenceDigest !== LLAMA_LICENSE_SHA256)
        throw new Error(
          `SHA-256 mismatch for the llama.cpp LICENSE: expected ${LLAMA_LICENSE_SHA256}, got ${licenceDigest}`,
        );
      writeFileSync(join(out, "LICENSE"), licence);
    }
    writeFileSync(
      join(out, "VERSION"),
      `llama.cpp ${LLAMA_RELEASE} ${targetName} ${target.sha256}\n`,
    );
    console.log(`Kept ${count} files (${(bytes / 1e6).toFixed(1)} MB) in ${out}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
