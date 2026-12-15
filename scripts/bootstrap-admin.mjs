import { AccountError, normalizeEmail } from '../src/server/accounts.ts';
import { loadConfig } from '../src/server/config.ts';
import { openStore } from '../src/server/store.ts';
import { PortalSetupError, startupDiagnostic } from '../src/server/startup-error.ts';

let store;
try {
  const email = normalizeEmail(process.argv[2]);
  if (!email) throw new AccountError(400, 'Indica un correo válido como primer argumento.');
  const demo = process.argv.includes('--demo');
  const env = demo ? process.env : {
    VERCEL: '1', PORTAL_ORIGIN: process.env.PORTAL_ORIGIN,
    DATABASE_URL: process.env.DATABASE_URL, DATABASE_URL_POOLED: process.env.DATABASE_URL_POOLED, POSTGRES_URL: process.env.POSTGRES_URL,
  };
  const config = loadConfig({ demo, env });
  store = await openStore(config);
  const invitation = await store.accounts.bootstrapAdmin(email);
  console.log('Abre este enlace privado para elegir la contraseña del superadministrador. Vence en 48 horas.');
  console.log(`${config.origin}/invitacion#${invitation.token}`);
} catch (error) {
  console.error(error instanceof AccountError || error instanceof PortalSetupError ? error.message : startupDiagnostic(error, 'Alta del superadministrador'));
  process.exitCode = 1;
} finally {
  await store?.close();
}
