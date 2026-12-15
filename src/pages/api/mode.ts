import type { NextApiRequest, NextApiResponse } from 'next';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('allow', 'GET');
    return res.status(405).json({ error: 'Método no permitido.' });
  }
  return res.status(200).json({ demo: process.env.VERCEL !== '1' && process.env.PORTAL_DEMO === '1' });
}
