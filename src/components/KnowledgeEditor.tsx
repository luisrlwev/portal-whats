import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { request } from '../client/api.ts';
import { knowledgeBusinessNameLimit, knowledgeFields } from '../types.ts';
import type { Knowledge, KnowledgeField } from '../types.ts';

const labels: Record<KnowledgeField, string> = {
  services: 'Servicios, productos y enlaces', terms: 'Condiciones comerciales', quoting: 'Qué preguntar para cotizar',
  tone: 'Tono de atención', humanSupport: 'Cuándo canalizar al equipo',
};

interface Props { visible: boolean; scope: string; report: (error: unknown) => void; clearError: () => void }

export function KnowledgeEditor({ visible, scope, report, clearError }: Props) {
  const path = `${scope}/knowledge`;
  const [knowledge, setKnowledge] = useState<Knowledge | null>(null);
  const [faqIds, setFaqIds] = useState<number[]>([]);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const nextId = useRef(0);
  const addButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<Knowledge>(path, 'GET', undefined, controller.signal).then(value => {
      setKnowledge(value);
      setFaqIds(value.content.faqs.map(() => nextId.current++));
    }).catch(report).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, reload, report]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!knowledge || saving || scope) return;
    clearError();
    setStatus('');
    setSaving(true);
    try {
      setKnowledge(await request<Knowledge>(path, 'PUT', knowledge));
      setStatus('Cambios guardados.');
    } catch (failure) { report(failure); }
    finally { setSaving(false); }
  }

  return <section aria-label="Base de conocimiento" hidden={!visible}>
    {knowledge ? <form className="knowledge-card" onSubmit={save} onInput={() => setStatus('')}>
      <fieldset disabled={saving} className="knowledge-fieldset">
        <div className="knowledge-fields">
          <label className="knowledge-business-name">Nombre del negocio o de la persona
            <input type="text" maxLength={knowledgeBusinessNameLimit} value={knowledge.content.businessName} readOnly={Boolean(scope)} required onChange={event => {
              const businessName = event.target.value;
              setKnowledge(current => current && ({ ...current, content: { ...current.content, businessName } }));
            }} />
          </label>
          {knowledgeFields.map(field => <label key={field}>{labels[field]}
            <textarea rows={field === 'humanSupport' ? 3 : 4} maxLength={3000} value={knowledge.content[field]} readOnly={Boolean(scope)} onChange={event => {
              const value = event.target.value;
              setKnowledge(current => current && ({ ...current, content: { ...current.content, [field]: value } }));
            }} />
          </label>)}
        </div>
        <div className="faq-head"><h2>Preguntas frecuentes</h2>{!scope && <button className="secondary" type="button" ref={addButton}
          disabled={knowledge.content.faqs.length >= 20} onClick={() => {
            const id = nextId.current++;
            setFaqIds(ids => [...ids, id]);
            setKnowledge(current => current && ({ ...current, content: { ...current.content, faqs: [...current.content.faqs, { question: '', answer: '' }] } }));
            setStatus('');
          }}>Agregar pregunta</button>}</div>
        {knowledge.content.faqs.map((faq, index) => {
          function change(field: 'question' | 'answer', value: string) {
            setKnowledge(current => current && ({ ...current, content: { ...current.content,
              faqs: current.content.faqs.map((item, position) => position === index ? { ...item, [field]: value } : item) } }));
          }
          return <div className="faq" key={faqIds[index]}>
            <label>Pregunta<input maxLength={180} value={faq.question} readOnly={Boolean(scope)} required onChange={event => change('question', event.target.value)} /></label>
            <label>Respuesta<textarea rows={2} maxLength={500} value={faq.answer} readOnly={Boolean(scope)} required onChange={event => change('answer', event.target.value)} /></label>
            {!scope && <button className="secondary" type="button" onClick={() => {
              setFaqIds(ids => ids.filter((_, position) => position !== index));
              setKnowledge(current => current && ({ ...current, content: { ...current.content, faqs: current.content.faqs.filter((_, position) => position !== index) } }));
              setStatus('');
              addButton.current?.focus();
            }}>Quitar pregunta</button>}
          </div>;
        })}
        {!scope && <footer className="knowledge-footer"><span role="status">{status}</span><button className="primary">Guardar cambios</button></footer>}
      </fieldset>
    </form> : loading ? <p role="status">Cargando la base de conocimiento…</p> :
      <button className="secondary" onClick={() => { clearError(); setReload(value => value + 1); }}>Volver a cargar</button>}
  </section>;
}
