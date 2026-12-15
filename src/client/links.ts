interface TextPart { text: string; href?: string }

export function textLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let start = 0;
  for (const match of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"\x00-\x1f]+/giu)) {
    const index = match.index;
    if (index > 0 && text[index - 1] === '@') continue;
    let link = match[0].replace(/[.,;:!?…]+$/u, '');
    while (link.endsWith(')') && link.split(')').length > link.split('(').length) link = link.slice(0, -1).replace(/[.,;:!?…]+$/u, '');
    if (!link) continue;
    let url: URL;
    try { url = new URL(/^www\./i.test(link) ? 'https://' + link : link); }
    catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    if (index > start) parts.push({ text: text.slice(start, index) });
    parts.push({ text: link, href: url.href });
    start = index + link.length;
  }
  if (start < text.length) parts.push({ text: text.slice(start) });
  return parts;
}
