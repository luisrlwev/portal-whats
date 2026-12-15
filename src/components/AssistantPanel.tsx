import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { request, wasAborted } from '../client/api.ts';
import type { AssistantReply, AssistantSettings } from '../types.ts';

const path = '/knowledge/assistant';
interface Props {
  connected: boolean;
  onEnabled: (enabled: boolean) => void;
  report: (error: unknown) => void;
  clearError: () => void;
}

export function AssistantPanel({ connected, onEnabled, report, clearError }: Props) {
  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<AssistantReply | null>(null);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<AssistantSettings>(path, 'GET', undefined, controller.signal).then(value => {
      setSettings(value);
      onEnabled(value.enabled);
    }).catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [onEnabled, reload, report]);

  async function toggle() {
    if (!settings?.available || busy) return;
    setBusy(true);
    setStatus('');
    clearError();
    try {
      const value = await request<AssistantSettings>(path, 'PUT', { enabled: !settings.enabled });
      setSettings(value);
      onEnabled(value.enabled);
      setStatus(value.enabled ? 'Las respuestas automáticas están activas.' : 'La bandeja está en atención manual.');
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings?.available || !question.trim() || testing) return;
    setTesting(true);
    setResult(null);
    clearError();
    try { setResult(await request<AssistantReply>(`${path}/preview`, 'POST', { question })); }
    catch (error) { report(error); }
    finally { setTesting(false); }
  }

  return <section className="admin-card assistant-panel" aria-label="Asistente de IA">
    <header className="assistant-header">
      <div><h2>Asistente de IA</h2>{settings?.available && <p>{settings.enabled ? 'Respuestas automáticas activas' : 'Atención manual'}</p>}</div>
      {settings?.available && <button type="button" className="secondary" disabled={busy} onClick={() => void toggle()}>
        {settings.enabled ? 'Desactivar respuestas automáticas' : 'Activar respuestas automáticas'}
      </button>}
    </header>
    {loading ? <p role="status">Consultando configuración…</p> : !settings ?
      <div><button type="button" className="secondary" onClick={() => { clearError(); setReload(value => value + 1); }}>Volver a cargar</button></div> :
      !settings.available ? <p>La agencia aún tiene que configurar OpenAI.</p> : <>
        <p>En modo automático, OpenAI usa la guía guardada y el texto reciente de la conversación para preparar la respuesta.</p>
        {!connected && <p>La prueba está disponible aquí. Conecta WhatsApp para responder a clientes reales.</p>}
        {status && <p role="status">{status}</p>}
        <form className="assistant-preview" onSubmit={preview}>
          <label>Pregunta de prueba<textarea value={question} onChange={event => setQuestion(event.target.value)} maxLength={1500} rows={2} required /></label>
          <div><button className="primary" disabled={testing || !question.trim()}>{testing ? 'Generando respuesta…' : 'Probar respuesta'}</button></div>
        </form>
        {result && <div className="assistant-result" role="status">
          <strong>{result.handoff ? 'La IA canalizaría al equipo' : 'Respuesta de prueba'}</strong>
          <p>{result.reply}</p>
        </div>}
      </>}
  </section>;
}
