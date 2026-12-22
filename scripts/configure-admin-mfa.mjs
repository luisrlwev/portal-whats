import { AccountError, normalizeEmail } from '../src/server/accounts.ts';
import { loadConfig } from '../src/server/config.ts';
import { openStore } from '../src/server/store.ts';
import { PortalSetupError, startupDiagnostic } from '../src/server/startup-error.ts';

let store;
try {
  const [rawEmail, ...flags] = process.argv.slice(2);
  const email = normalizeEmail(rawEmail);
  if (!email || flags.some(flag => flag !== '--replace' && flag !== '--demo')) {
    throw new AccountError(400, 'Uso: configure-admin-mfa.mjs correo [--replace] [--demo]');
  }
  const demo = flags.includes('--demo');
  const { PORTAL_ORIGIN, DATABASE_URL, DATABASE_URL_POOLED, POSTGRES_URL, PORTAL_ADMIN_MFA_KEY } = process.env;
  const env = demo ? { PORTAL_ADMIN_MFA_KEY } : {
    VERCEL: '1', PORTAL_ORIGIN, DATABASE_URL, DATABASE_URL_POOLED, POSTGRES_URL, PORTAL_ADMIN_MFA_KEY,
  };
  const config = loadConfig({ demo, env });
  if (!config.adminMfaKey) throw new AccountError(503, 'Configura PORTAL_ADMIN_MFA_KEY con 32 bytes en Base64.');
  store = await openStore(config);
  const secret = await store.accounts.configureAdminMfa(email, flags.includes('--replace'));
  console.log('Agrega una cuenta de Citas por Whats en tu app autenticadora con la clave de abajo. Selecciona «basada en tiempo».');
  console.log('Esta clave es privada. Las sesiones anteriores del superadministrador quedaron cerradas.');
  console.log(secret);
} catch (error) {
  console.error(error instanceof AccountError || error instanceof PortalSetupError ? error.message : startupDiagnostic(error, 'Configurar verificación en dos pasos'));
  process.exitCode = 1;
} finally {
  await store?.close();
}
