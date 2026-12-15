import { AccountError, normalizeEmail } from '../src/server/accounts.ts';
import { loadConfig } from '../src/server/config.ts';
import { openStore } from '../src/server/store.ts';
import { PortalSetupError, startupDiagnostic } from '../src/server/startup-error.ts';

let store;
try {
  const email = normalizeEmail(process.argv[2]);
  if (!email) throw new AccountError(400, 'Indica un correo válido como primer argumento.');
  const demo = process.argv.includes('--demo');
  const moveIndex = process.argv.indexOf('--move-business-account-to', 3);
  const moveBusinessAccountTo = moveIndex === -1 ? undefined : normalizeEmail(process.argv[moveIndex + 1]);
  if (moveIndex !== -1 && (!moveBusinessAccountTo || moveBusinessAccountTo === email)) {
    throw new AccountError(400, 'Indica un correo válido y distinto después de --move-business-account-to.');
  }
  if (demo && moveBusinessAccountTo) throw new AccountError(400, 'El cambio de correo con este comando requiere PostgreSQL.');
  const env = demo ? process.env : {
    VERCEL: '1', PORTAL_ORIGIN: process.env.PORTAL_ORIGIN,
    DATABASE_URL: process.env.DATABASE_URL, DATABASE_URL_POOLED: process.env.DATABASE_URL_POOLED, POSTGRES_URL: process.env.POSTGRES_URL,
  };
  const config = loadConfig({ demo, env });
  store = await openStore(config);
  const invitation = await store.accounts.bootstrapAdmin(email, moveBusinessAccountTo);
  if (moveBusinessAccountTo) console.log('Se actualizó el correo del negocio. Su contraseña sigue siendo la misma.');
  console.log('Abre este enlace privado para elegir la contraseña del superadministrador. Vence en 48 horas.');
  console.log(`${config.origin}/invitacion#${invitation.token}`);
} catch (error) {
  console.error(error instanceof AccountError || error instanceof PortalSetupError ? error.message : startupDiagnostic(error, 'Alta del superadministrador'));
  process.exitCode = 1;
} finally {
  await store?.close();
}
