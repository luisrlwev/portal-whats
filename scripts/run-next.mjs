import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const require = createRequire(import.meta.url);
const demo = process.argv.includes('--demo');
const production = process.argv.includes('--production');
if (!demo && existsSync('.env')) process.loadEnvFile('.env');
const port = Number(process.env.PORT || 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválido.');
const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), production ? 'start' : 'dev',
  '--hostname', '127.0.0.1', '--port', String(port)], {
  env: { ...process.env, PORT: String(port), PORTAL_DEMO: demo ? '1' : '0' }, stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
