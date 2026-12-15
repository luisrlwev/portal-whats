import type { NextApiRequest, NextApiResponse } from 'next';
import { waitUntil } from '@vercel/functions';
import { loadConfig } from '../../server/config.ts';
import { startupDiagnostic } from '../../server/startup-error.ts';
import type { createPortal } from '../../server/portal.ts';

export const config = { api: { bodyParser: false, externalResolver: true } };

let portal: ReturnType<typeof createPortal> | undefined;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  let active: Awaited<ReturnType<typeof createPortal>>;
  try {
    // Open the database at runtime, so building Next does not require credentials or data.
    portal ??= (async () => {
      const settings = loadConfig({ demo: process.env.PORTAL_DEMO === '1' });
      const { createPortal } = await import('../../server/portal.ts');
      return createPortal(settings, { defer: process.env.VERCEL === '1' ? waitUntil : undefined });
    })();
    const opening = portal;
    try { active = await opening; }
    catch (error) { if (portal === opening) portal = undefined; throw error; }
  } catch (error) {
    console.error('Configuración del portal:', startupDiagnostic(error, 'Inicio del servicio de acceso'));
    res.setHeader('cache-control', 'no-store');
    return res.status(503).json({ error: 'El servicio de acceso aún no está disponible. Revisa la configuración del portal y su base de datos.' });
  }
  await active.handle(req, res);
}
