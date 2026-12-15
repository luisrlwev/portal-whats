import type { NextApiRequest, NextApiResponse } from 'next';
import { loadConfig } from '../../server/config.ts';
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
      return createPortal(settings);
    })();
    const opening = portal;
    try { active = await opening; }
    catch (error) { if (portal === opening) portal = undefined; throw error; }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    console.error('Configuración del portal:', typeof code === 'string' ? code : error instanceof Error ? error.name : 'Error desconocido');
    res.setHeader('cache-control', 'no-store');
    return res.status(503).json({ error: 'El servicio de acceso aún no está disponible. Revisa la configuración del portal y su base de datos.' });
  }
  await active.handle(req, res);
}
