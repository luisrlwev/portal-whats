import { useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage, request } from '../client/api.ts';
import { assistantContextLimit, assistantContextMessageLimit, assistantQuestionLimit } from '../types.ts';
import type { AssistantMessage, AssistantReply } from '../types.ts';
import { LinkedText } from './LinkedText.tsx';

interface PreviewTurn { question: string; answer: AssistantReply }
export type PreviewAnswer = (question: string, context: AssistantMessage[], signal: AbortSignal) => Promise<AssistantReply>;

const askAssistant: PreviewAnswer = (question, context, signal) =>
  request<AssistantReply>('/knowledge/assistant/preview', 'POST', { question, context }, signal);

interface Props {
  visible: boolean;
  report: (error: unknown) => void;
  ask?: PreviewAnswer;
  description?: string;
  examples?: string[];
}

export function AssistantPreviewChat({ visible, report, ask = askAssistant, description, examples }: Props) {
  const [turns, setTurns] = useState<PreviewTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (visible && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [visible, turns, pending]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const context = turns.slice(-(assistantContextLimit / 2)).flatMap<AssistantMessage>(({ question, answer }) => [
      { direction: 'in', body: question.slice(0, assistantContextMessageLimit) },
      { direction: 'out', body: answer.reply.slice(0, assistantContextMessageLimit) },
    ]);
    setError('');
    setPending(question);
    setDraft('');
    input.current?.focus({ preventScroll: true });
    try {
      const answer = await ask(question, context, controller.signal);
      if (!controller.signal.aborted) setTurns(current => [...current, { question, answer }]);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setDraft(question);
      if (failure instanceof ApiError && failure.status === 401) report(failure);
      else setError(errorMessage(failure));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending('');
    }
  }

  function reset() {
    if (active.current) return;
    setTurns([]);
    setDraft('');
    setError('');
    input.current?.focus({ preventScroll: true });
  }

  return <section className="assistant-preview-chat" aria-labelledby="assistant-preview-title">
    <header className="assistant-preview-header">
      <div>
        <h3 id="assistant-preview-title">Chat de prueba</h3>
        <p>{description ?? 'Usa la guía guardada y los mensajes recientes del chat. Los mensajes de prueba solo aparecen aquí.'}</p>
      </div>
      <button type="button" className="secondary" onClick={reset} disabled={Boolean(pending) || !(turns.length || draft || error)}>Nuevo chat</button>
    </header>
    <div ref={log} className="assistant-preview-log" role="log" aria-label="Conversación de prueba" tabIndex={0}>
      {!turns.length && !pending && <p className="assistant-preview-empty">Escribe como si fueras un cliente.</p>}
      {turns.map(({ question, answer }, index) => <div className="assistant-preview-turn" key={index}>
        <div className="message out"><strong>Tú</strong><p>{question}</p></div>
        <div className="message">
          <strong>Asistente</strong>
          <p><LinkedText text={answer.reply} /></p>
          {answer.handoff && <small>En WhatsApp, esta respuesta solicitaría atención humana.</small>}
        </div>
      </div>)}
      {pending && <div className="assistant-preview-turn">
        <div className="message out"><strong>Tú</strong><p>{pending}</p></div>
        <p className="assistant-preview-pending">El asistente está escribiendo…</p>
      </div>}
    </div>
    <form className="assistant-preview-composer" onSubmit={event => { event.preventDefault(); void send(draft); }}>
      {examples && <div className="demo-examples" aria-label="Preguntas de ejemplo">
        {examples.map(question => <button className="secondary" type="button" key={question} disabled={Boolean(pending)}
          onClick={() => void send(question)}>{question}</button>)}
      </div>}
      <label htmlFor="assistant-preview-draft">Mensaje de prueba</label>
      <div className="reply-row">
        <textarea id="assistant-preview-draft" ref={input} value={draft} rows={2} maxLength={assistantQuestionLimit}
          readOnly={Boolean(pending)} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send(draft);
          }} />
        <button className="primary" type="submit" disabled={Boolean(pending) || !draft.trim()}>Enviar</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  </section>;
}
