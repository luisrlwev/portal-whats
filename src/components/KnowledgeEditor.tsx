import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, request } from '../client/api.ts';
import { faqAttachmentAccept, faqAttachmentMaxBytes, faqAttachmentPath } from '../faq-attachment.ts';
import { textLinks } from '../client/links.ts';
import { knowledgeBusinessNameLimit, knowledgeFields } from '../types.ts';
import type { Faq, FaqAttachment, Knowledge, KnowledgeField } from '../types.ts';

const labels: Record<KnowledgeField, string> = {
  services: 'Servicios, productos y enlaces', terms: 'Condiciones comerciales', quoting: 'Qué preguntar para cotizar',
  tone: 'Tono de atención', humanSupport: 'Cuándo canalizar al equipo',
};

interface Props { visible: boolean; scope: string; mode: 'read' | 'edit' | 'append'; report: (error: unknown) => void; clearError: () => void }

function FileField({ file, staged, onPick, onRemove }: {
  file?: FaqAttachment; staged?: boolean; onPick?: (file: File) => void; onRemove?: () => void;
}) {
  if (!file && !onPick) return null;
  return <div className="faq-file">
    {file && <div className="faq-file-name">
      {staged ? <span>{file.name} · Pendiente de guardar</span> :
        <a className="text-link" href={faqAttachmentPath(file.id)} target="_blank" rel="noreferrer">{file.name}</a>}
      {onRemove && <button type="button" className="secondary" onClick={onRemove}>Quitar archivo</button>}
    </div>}
    {onPick && <label>{file ? 'Reemplazar archivo' : 'Adjuntar archivo'}
      <input type="file" accept={faqAttachmentAccept} onChange={event => {
        const picked = event.target.files?.[0];
        event.target.value = '';
        if (picked) onPick(picked);
      }} />
    </label>}
  </div>;
}

export function KnowledgeEditor({ visible, scope, mode, report, clearError }: Props) {
  const path = `${scope}/knowledge`;
  const canEdit = mode === 'edit';
  const [knowledge, setKnowledge] = useState<Knowledge | null>(null);
  const [faqIds, setFaqIds] = useState<number[]>([]);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [stagedIds, setStagedIds] = useState<string[]>([]);
  const [newAttachment, setNewAttachment] = useState<FaqAttachment>();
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
    if (!knowledge || saving || uploading || !canEdit) return;
    clearError();
    setStatus('');
    setSaving(true);
    try {
      setKnowledge(await request<Knowledge>(path, 'PUT', knowledge));
      setStagedIds([]);
      setStatus('Cambios guardados.');
    } catch (failure) { report(failure); }
    finally { setSaving(false); }
  }

  async function addFaq(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!knowledge || saving || uploading || mode !== 'append') return;
    const form = event.currentTarget;
    const { question, answer } = Object.fromEntries(new FormData(form));
    clearError();
    setStatus('');
    setSaving(true);
    try {
      const updated = await request<Knowledge>(`${path}/faqs`, 'POST', { version: knowledge.version, question, answer, attachment: newAttachment });
      setKnowledge(updated);
      setNewAttachment(undefined);
      setFaqIds(updated.content.faqs.map(() => nextId.current++));
      form.reset();
      setStatus('Pregunta agregada.');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) setReload(value => value + 1);
      report(failure);
    } finally { setSaving(false); }
  }

  async function upload(file: File, onUpload: (attachment: FaqAttachment) => void) {
    if (uploading || saving) return;
    clearError();
    setStatus('');
    if (file.size > faqAttachmentMaxBytes) {
      report(new Error('El archivo pesa más de 4 MB.'));
      return;
    }
    setUploading(true);
    try {
      const attachment = await request<FaqAttachment>(`${path}/faq-files?${new URLSearchParams({ name: file.name })}`, 'POST', file);
      setStagedIds(ids => [...ids, attachment.id]);
      onUpload(attachment);
    } catch (failure) { report(failure); }
    finally { setUploading(false); }
  }

  return <section aria-label="Base de conocimiento" hidden={!visible}>
    {knowledge ? <form className="knowledge-card" onSubmit={save} onInput={() => setStatus('')}>
      <fieldset disabled={saving || uploading} className="knowledge-fieldset">
        <div className="knowledge-fields">
          <label className="knowledge-business-name">Nombre del negocio o de la persona
            <input type="text" maxLength={knowledgeBusinessNameLimit} value={knowledge.content.businessName} readOnly={!canEdit} required onChange={event => {
              const businessName = event.target.value;
              setKnowledge(current => current && ({ ...current, content: { ...current.content, businessName } }));
            }} />
          </label>
          {knowledgeFields.map(field => <label key={field}>{labels[field]}
            <textarea rows={field === 'humanSupport' ? 3 : 4} maxLength={3000} value={knowledge.content[field]} readOnly={!canEdit} onChange={event => {
              const value = event.target.value;
              setKnowledge(current => current && ({ ...current, content: { ...current.content, [field]: value } }));
            }} />
          </label>)}
        </div>
        <div className="faq-head"><h2>Preguntas frecuentes</h2>{canEdit && <button className="secondary" type="button" ref={addButton}
          disabled={knowledge.content.faqs.length >= 20} onClick={() => {
            const id = nextId.current++;
            setFaqIds(ids => [...ids, id]);
            setKnowledge(current => current && ({ ...current, content: { ...current.content, faqs: [...current.content.faqs, { question: '', answer: '' }] } }));
            setStatus('');
          }}>Agregar pregunta</button>}</div>
        {canEdit && <p className="faq-help">PDF, JPG, PNG o WebP de hasta 4 MB por pregunta. Cualquier persona con el enlace de un archivo guardado puede abrirlo.</p>}
        {knowledge.content.faqs.map((faq, index) => {
          function change(fields: Partial<Faq>) {
            setKnowledge(current => current && ({ ...current, content: { ...current.content,
              faqs: current.content.faqs.map((item, position) => position === index ? { ...item, ...fields } : item) } }));
            setStatus('');
          }
          const links = [...new Map(textLinks(faq.answer).filter(part => part.href).map(part => [part.href, part])).values()];
          return <div className="faq" key={faqIds[index]}>
            <label>Pregunta<input maxLength={180} value={faq.question} readOnly={!canEdit} required onChange={event => change({ question: event.target.value })} /></label>
            <label>Respuesta<textarea rows={2} maxLength={500} value={faq.answer} readOnly={!canEdit} required={!faq.attachment}
              onChange={event => change({ answer: event.target.value })} /></label>
            {links.map(link => <div key={link.href}><a className="text-link" href={link.href} target="_blank" rel="noreferrer">{link.text}</a></div>)}
            <FileField file={faq.attachment} staged={Boolean(faq.attachment && stagedIds.includes(faq.attachment.id))}
              onPick={canEdit ? file => void upload(file, attachment => change({ attachment })) : undefined}
              onRemove={canEdit ? () => change({ attachment: undefined }) : undefined} />
            {canEdit && <button className="secondary" type="button" onClick={() => {
              setFaqIds(ids => ids.filter((_, position) => position !== index));
              setKnowledge(current => current && ({ ...current, content: { ...current.content, faqs: current.content.faqs.filter((_, position) => position !== index) } }));
              setStatus('');
              addButton.current?.focus();
            }}>Quitar pregunta</button>}
          </div>;
        })}
        {canEdit && <footer className="knowledge-footer"><span role="status">{uploading ? 'Subiendo archivo…' : status}</span><button className="primary">Guardar cambios</button></footer>}
      </fieldset>
    </form> : loading ? <p role="status">Cargando la base de conocimiento…</p> :
      <button className="secondary" onClick={() => { clearError(); setReload(value => value + 1); }}>Volver a cargar</button>}
    {knowledge && mode === 'append' && <form className="knowledge-card faq-add" onSubmit={addFaq}>
      <fieldset className="knowledge-fieldset faq-add-fields" disabled={saving || uploading}>
        <h2>Agregar pregunta frecuente</h2>
        <label>Pregunta<input name="question" maxLength={180} required /></label>
        <label>Respuesta<textarea name="answer" rows={3} maxLength={500} required={!newAttachment} /></label>
        <p className="faq-help">PDF, JPG, PNG o WebP de hasta 4 MB. Cualquier persona con el enlace del archivo guardado puede abrirlo.</p>
        <FileField file={newAttachment} staged onPick={file => void upload(file, setNewAttachment)} onRemove={() => setNewAttachment(undefined)} />
        {knowledge.content.faqs.length >= 20 && <p>La guía alcanzó el límite de 20 preguntas.</p>}
        <div className="knowledge-footer"><span role="status">{uploading ? 'Subiendo archivo…' : status}</span>
          <button className="primary" disabled={loading || knowledge.content.faqs.length >= 20}>Agregar pregunta</button></div>
      </fieldset>
    </form>}
  </section>;
}
