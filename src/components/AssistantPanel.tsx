import { useEffect, useState } from 'react';
import { request, wasAborted } from '../client/api.ts';
import type { AssistantQuotaStatus, AssistantSettings } from '../types.ts';
import { AssistantPreviewChat } from './AssistantPreviewChat.tsx';

const path = '/knowledge/assistant';
interface Props {
  visible: boolean;
  quota?: AssistantQuotaStatus;
  onEnabled: (enabled: boolean) => void;
  report: (error: unknown) => void;
  clearError: () => void;
}

export function AssistantPanel({ visible, quota, onEnabled, report, clearError }: Props) {
  const [settings, setSettings] = useState<AssistantSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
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
      setStatus(value.enabled ? 'La configuración de atención automática se guardó.' : 'La bandeja está en atención manual.');
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }

  const mode = !settings?.enabled ? 'Atención manual' : quota === 'paused' ? 'Respuestas automáticas pausadas por la agencia' :
    quota === 'reached' ? 'Respuestas automáticas para conversaciones ya atendidas por la IA' : 'Respuestas automáticas activas';
  return <section className="admin-card assistant-panel" aria-label="Asistente de IA" hidden={!visible}>
    <header className="assistant-header">
      <div><h2>Asistente de IA</h2>{settings?.available && <p>{mode}</p>}</div>
      {settings?.available && <button type="button" className="secondary" disabled={busy} onClick={() => void toggle()}>
        {settings.enabled ? 'Desactivar respuestas automáticas' : 'Activar respuestas automáticas'}
      </button>}
    </header>
    {loading ? <p role="status">Consultando configuración…</p> : !settings ?
      <div><button type="button" className="secondary" onClick={() => { clearError(); setReload(value => value + 1); }}>Volver a cargar</button></div> :
      !settings.available ? <p>La agencia aún tiene que configurar OpenAI.</p> : <>
        <p>En modo automático, OpenAI usa la guía guardada y el texto reciente de la conversación para preparar la respuesta.</p>
        {status && <p role="status">{status}</p>}
        <AssistantPreviewChat visible={visible} report={report} />
      </>}
  </section>;
}
