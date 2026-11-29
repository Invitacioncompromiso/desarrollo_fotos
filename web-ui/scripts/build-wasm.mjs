// Cross-platform port of build-wasm.sh, so the build also works on Windows
// without bash. Compiles png2svg-core for wasm32 and generates JS bindings into
// src/pkg. See build-wasm.sh for the reasoning behind each step.

import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'web-ui', 'src', 'pkg');

// No shell: cargo, rustup and wasm-bindgen are real executables, and going
// through cmd.exe would split paths that contain spaces.
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });

// wasm-bindgen-cli must match the wasm-bindgen crate exactly, so read the
// version from the lockfile rather than pinning it here.
const lock = readFileSync(join(root, 'Cargo.lock'), 'utf8');
const version = lock.match(/name = "wasm-bindgen"\r?\nversion = "([^"]+)"/)?.[1];
if (!version) {
  console.error('could not read the wasm-bindgen version from Cargo.lock');
  process.exit(1);
}

let installed = '';
try {
  installed = execFileSync('wasm-bindgen', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .trim()
    .split(/\s+/)[1] ?? '';
} catch {
  // not installed
}

if (installed !== version) {
  console.log(`installing wasm-bindgen-cli ${version} (found '${installed || 'none'}')`);
  run('cargo', ['install', 'wasm-bindgen-cli', '--version', version, '--locked']);
}

run('rustup', ['target', 'add', 'wasm32-unknown-unknown']);
run('cargo', [
  'build',
  '--manifest-path', join(root, 'Cargo.toml'),
  '-p', 'png2svg-core',
  '--target', 'wasm32-unknown-unknown',
  '--release',
  '--no-default-features',
]);

rmSync(out, { recursive: true, force: true });
run('wasm-bindgen', [
  '--target', 'web',
  '--out-dir', out,
  join(root, 'target', 'wasm32-unknown-unknown', 'release', 'png2svg_core.wasm'),
]);

console.log(`wrote ${out}`);
console.log(readdirSync(out).join('\n'));
