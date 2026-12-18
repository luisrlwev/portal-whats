import { siteName } from './site.ts';

export function demoWhatsAppNumber(value: string | undefined) {
  const input = value?.trim() ?? '';
  const link = /^https:\/\/wa\.me\/([1-9]\d{6,14})\/?(?:\?[^#]*)?$/i.exec(input);
  if (link) return link[1];

  const number = input.replace(/[\s()-]/g, '').replace(/^\+/, '');
  return /^[1-9]\d{6,14}$/.test(number) ? number : null;
}

export function demoWhatsAppLink(number: string, fields: { name: string; business: string; email: string; availability: string }) {
  const destination = demoWhatsAppNumber(number);
  const name = fields.name.trim().replace(/\s+/g, ' ');
  const business = fields.business.trim().replace(/\s+/g, ' ');
  const email = fields.email.trim();
  const availability = fields.availability.trim().replace(/\s+/g, ' ');
  if (!destination || !name || !business || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;

  const url = new URL(`https://wa.me/${destination}`);
  const lines = [
    `Hola, quiero solicitar una demo de ${siteName}.`,
    '',
    `Mi nombre: ${name}`,
    `Mi negocio: ${business}`,
    `Mi correo electrónico: ${email}`,
  ];
  if (availability) lines.push(`Horario que me conviene: ${availability}`);
  url.searchParams.set('text', lines.join('\n'));
  return url.href;
}
