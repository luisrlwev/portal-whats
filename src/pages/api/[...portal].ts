import type { NextApiRequest, NextApiResponse } from 'next';
import { loadConfig } from '../../server/config.ts';
import type { createPortal } from '../../server/portal.ts';

export const config = { api: { bodyParser: false, externalResolver: true } };

let portal: ReturnType<typeof createPortal> | undefined;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.VERCEL === '1') {
    res.setHeader('cache-control', 'no-store');
    return res.status(503).json({ error: 'El inicio de sesión aún no está disponible en este despliegue. Falta conectar el almacenamiento del portal.' });
  }
  try {
    // Open the database at runtime, so building Next does not require credentials or data.
    if (!portal) {
      const settings = loadConfig({ demo: process.env.PORTAL_DEMO === '1' });
      const { createPortal } = await import('../../server/portal.ts');
      portal ??= createPortal(settings);
    }
  } catch (error) {
    console.error('Configuración del portal:', error instanceof Error ? error.message : 'Error desconocido');
    res.setHeader('cache-control', 'no-store');
    return res.status(503).json({ error: 'El portal aún no está configurado.' });
  }
  await portal.handle(req, res);
}
