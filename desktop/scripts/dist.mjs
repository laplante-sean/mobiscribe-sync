#!/usr/bin/env node
// Build the Windows app: `node scripts/dist.mjs [--dir]`. From WSL, electron-builder's Wine calls are served by
// scripts/wine-shim (runs the Windows tools natively via interop). On Windows no shim is needed.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const here = path.resolve(import.meta.dirname, '..');
const env = { ...process.env };
if (process.platform === 'linux') env.PATH = `${path.join(here, 'scripts', 'wine-shim')}${path.delimiter}${env.PATH}`;
const args = ['electron-builder', '--win', '--x64', ...(process.argv.includes('--dir') ? ['--dir'] : [])];
const r = spawnSync('npx', args, { cwd: here, env, stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
