export function wantsPerson(body: string) {
  const text = body.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
  return /^(?:humano|asesor|atencion humana|persona)[.!?\s]*$/i.test(text) ||
    /\b(?:hablar|contactar|comunicarme)\s+con\s+(?:una persona|alguien del equipo|(?:un |una )?(?:asesor(?:a)?|agente humano|humano))\b/i.test(text);
}
