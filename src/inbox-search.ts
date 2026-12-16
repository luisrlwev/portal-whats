export const foldInboxSearch = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();

export function phoneSearchTerm(text: string) {
  return /^[+\d().\s-]+$/.test(text) ? text.replace(/\D/g, '') : '';
}
