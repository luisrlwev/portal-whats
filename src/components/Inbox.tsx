import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage } from '../client/api.ts';
import { inboxApi } from '../client/inbox.ts';
import type { InboxSource } from '../client/inbox.ts';
import { LinkedText } from './LinkedText.tsx';
import { conversationStatuses, conversationStatusLabels, inboxSearchLimit } from '../types.ts';
import type { Contact, ConversationStatus, ConversationWork, ConversationWorkInput, InboxFilters, InboxPage, InboxTeam, Message, ReplyInput, ThreadPage } from '../types.ts';

const clock = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const delivery = { received: '', sending: 'En proceso', unknown: 'Sin confirmación', accepted: 'Aceptado', sent: 'Enviado',
  delivered: 'Entregado', read: 'Leído', failed: 'Rechazado' };
const media: Record<string, string> = { image: 'Imagen', audio: 'Audio', video: 'Video', document: 'Documento', sticker: 'Sticker',
  location: 'Ubicación', contacts: 'Contacto', interactive: 'Mensaje interactivo' };

function contactLabel(contact: Contact) {
  if (contact.contact_username) return `@${contact.contact_username}`;
  return contact.contact_phone ? `+${contact.contact_phone}` : 'Contacto de WhatsApp';
}

function initials(label: string) {
  return label.trim().split(/\s+/).slice(0, 2).map(part => /\p{L}/u.test(part[0] ?? '') ? part[0] : '').join('').toUpperCase() || '#';
}

function dateLabel(timestamp: number) {
  const date = new Date(timestamp);
  return date.toDateString() === new Date().toDateString() ? clock.format(date) : day.format(date);
}

function mergeById<T extends { id: string }>(first: T[], second: T[]) {
  return [...new Map([...first, ...second].map(row => [row.id, row])).values()];
}

interface SharedProps { visible: boolean; demo: boolean; scope: string; report: (error: unknown) => void; clearError: () => void }
type LoadedThread = ThreadPage & { expanded?: boolean };

export function Inbox({ visible, demo, scope, report, clearError, source, attentionRequest = 0 }:
  SharedProps & { source?: InboxSource; attentionRequest?: number }) {
  const data = useMemo(() => source ?? inboxApi(scope), [scope, source]);
  const poll = !source;
  const [filters, setFilters] = useState<InboxFilters>({ pending: false, search: '', status: '', assignment: '' });
  const [searchDraft, setSearchDraft] = useState('');
  const [team, setTeam] = useState<InboxTeam | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [list, setList] = useState<InboxPage | null>(null);
  const [paging, setPaging] = useState(false);
  const listSequence = useRef(0);
  const listDepth = useRef(1);
  const pagingList = useRef(false);
  const allFilter = useRef<HTMLButtonElement>(null);
  const { pending, search, status, assignment } = filters;

  const updateFilters = useCallback((changes: Partial<InboxFilters>) => {
    listSequence.current++;
    listDepth.current = 1;
    clearError();
    setList(null);
    setFilters(current => ({ ...current, ...changes }));
  }, [clearError]);

  useEffect(() => {
    if (!attentionRequest) return;
    setActive(null);
    setSearchDraft('');
    updateFilters({ pending: true, search: '', status: '', assignment: '' });
  }, [attentionRequest, updateFilters]);

  useEffect(() => {
    const next = searchDraft.trim();
    if (next === search) return;
    const timer = window.setTimeout(() => updateFilters({ search: next }), next ? 260 : 0);
    return () => window.clearTimeout(timer);
  }, [search, searchDraft, updateFilters]);

  useEffect(() => {
    if (!visible || !data.team) return;
    const controller = new AbortController();
    const load = () => data.team?.(controller.signal).then(setTeam).catch(error => {
      if (!controller.signal.aborted) report(error);
    });
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30_000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [data, report, visible]);

  const refresh = useCallback(async (before: string | null = null, signal?: AbortSignal) => {
    if (pagingList.current && !before) return;
    const sequence = ++listSequence.current;
    const page = (cursor: string | null) => data.page(filters, cursor, signal);
    try {
      const fresh = await page(before);
      if (sequence !== listSequence.current || signal?.aborted) return;
      if (before) {
        listDepth.current++;
        setList(current => current ? { ...fresh, conversations: mergeById(current.conversations, fresh.conversations) } : fresh);
      } else {
        for (let loaded = 1; loaded < listDepth.current && fresh.next; loaded++) {
          const older = await page(fresh.next);
          if (sequence !== listSequence.current || signal?.aborted) return;
          fresh.conversations = mergeById(fresh.conversations, older.conversations);
          fresh.next = older.next;
        }
        setList(fresh);
      }
      if (!filters.pending && fresh.conversations.length && !matchMedia('(max-width: 580px)').matches) {
        setActive(current => current ?? fresh.conversations[0].id);
      }
    } catch (failure) {
      if (sequence === listSequence.current && !signal?.aborted) report(failure);
    }
  }, [data, filters, report]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void refresh(null, controller.signal);
    const interval = poll ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(null, controller.signal);
    }, 7000) : undefined;
    return () => { if (interval !== undefined) window.clearInterval(interval); controller.abort(); };
  }, [poll, refresh, visible]);

  async function more() {
    if (!list?.next || pagingList.current) return;
    setPaging(true);
    pagingList.current = true;
    clearError();
    try { await refresh(list.next); }
    finally { pagingList.current = false; setPaging(false); }
  }

  const count = list?.humanPending ?? 0;
  return <section className={`inbox${active ? ' chat-open' : ''}`} aria-label="Bandeja" hidden={!visible}>
    <div className="inbox-list">
      <div className="inbox-search">
        <label>
          <span className="sr-only">Buscar conversaciones</span>
          <input type="search" placeholder="Nombre, número o mensaje" value={searchDraft} maxLength={inboxSearchLimit} disabled={paging}
            onChange={event => setSearchDraft(event.target.value)} />
        </label>
        {!source && <div className="inbox-selects">
          <label><span className="sr-only">Filtrar por estado</span>
            <select value={status} disabled={paging} onChange={event => updateFilters({ status: event.target.value as InboxFilters['status'] })}>
              <option value="">Todos los estados</option>
              {conversationStatuses.map(value => <option key={value} value={value}>{conversationStatusLabels[value]}</option>)}
            </select>
          </label>
          <label><span className="sr-only">Filtrar por asignación</span>
            <select value={assignment} disabled={paging} onChange={event => updateFilters({ assignment: event.target.value as InboxFilters['assignment'] })}>
              <option value="">Todas las asignaciones</option>
              {data.team && <option value="mine">Asignadas a mí</option>}
              <option value="unassigned">Sin asignar</option>
            </select>
          </label>
        </div>}
      </div>
      <div className="filters" aria-label="Filtrar conversaciones">
        <button ref={allFilter} type="button" aria-pressed={!pending} disabled={paging} onClick={() => { if (pending) updateFilters({ pending: false }); }}>Todas</button>
        <button type="button" aria-pressed={pending} disabled={paging} onClick={() => { if (!pending) updateFilters({ pending: true }); }}>Piden atención <span id="pending-count">{count}</span></button>
      </div>
      <div className="conversation-list">
        {list ? list.conversations.map(row => {
          const name = row.contact_name || contactLabel(row);
          return <button className="conversation" type="button" key={row.id} aria-current={row.id === active ? true : undefined}
            onClick={() => { clearError(); setActive(row.id); }}>
            <span className="avatar" aria-hidden="true">{initials(name)}</span>
            <span className="summary"><span className="summary-head"><strong>{name}</strong><time>{dateLabel(row.last_message_at)}</time></span>
              <span className="preview">{row.preview || 'Conversación de WhatsApp'}</span>
              {!source && <span className="inbox-work-summary">
                <span className={`work-status work-${row.work.status}`}>{conversationStatusLabels[row.work.status]}</span>
                <span title={row.work.assignee?.email}>{row.work.assignee?.id === team?.viewerId && row.work.assignee ? 'Asignada a ti' : row.work.assignee?.email ?? 'Sin asignar'}</span>
              </span>}
              {row.human_requested_at !== null && <span className="priority">Requiere atención humana</span>}
              {row.work.manualControl && row.human_requested_at === null && <span className="priority">Atención manual</span>}</span>
          </button>;
        }) : <p className="inbox-empty" role="status">Cargando conversaciones…</p>}
        {list && !list.conversations.length && <p className="inbox-empty">
          {search || status || assignment ? 'No hay conversaciones que coincidan.' : pending ? 'No hay solicitudes de atención pendientes.' : 'Los mensajes de tu número de WhatsApp aparecerán aquí.'}
        </p>}
      </div>
      {list?.next && <button type="button" className="secondary more" disabled={paging || searchDraft.trim() !== search} onClick={() => void more()}>Cargar más</button>}
    </div>
    <div className="chat">
      {active ? <Chat key={active} id={active} visible={visible} demo={demo} scope={scope} report={report} clearError={clearError} refreshInbox={refresh} data={data} poll={poll}
        team={team} showTracking={!source}
        onBack={() => { setActive(null); window.requestAnimationFrame(() => allFilter.current?.focus()); }} /> :
        <div className="empty-chat">Selecciona una conversación.</div>}
    </div>
  </section>;
}

interface ChatProps extends SharedProps {
  id: string; onBack: () => void; refreshInbox: () => Promise<void>; data: InboxSource; poll: boolean; team: InboxTeam | null; showTracking: boolean;
}

function Chat({ id, visible, demo, scope, onBack, report, clearError, refreshInbox, data, poll, team, showTracking }: ChatProps) {
  const [thread, setThread] = useState<LoadedThread | null>(null);
  const [reply, setReply] = useState('');
  const [replyStatus, setReplyStatus] = useState('');
  const [sending, setSending] = useState(false);
  const [paging, setPaging] = useState(false);
  const [demoError, setDemoError] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [trackingNotice, setTrackingNotice] = useState('');
  const lastDraft = useRef<ReplyInput | null>(null);
  const readSequence = useRef(0);
  const paused = useRef(false);
  const pane = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<{ bottom?: boolean; height?: number } | null>(null);

  const refresh = useCallback(async (options: { before?: string; end?: boolean; signal?: AbortSignal } = {}) => {
    const { before, end, signal } = options;
    if (paused.current && !before && !end) return;
    const sequence = ++readSequence.current;
    try {
      const fresh = await data.thread(id, before, signal);
      if (sequence !== readSequence.current || signal?.aborted) return;
      const box = pane.current;
      scroll.current = before && box ? { height: box.scrollHeight } :
        { bottom: end || !box || box.scrollHeight - box.clientHeight - box.scrollTop < 60 };
      setThread(current => {
        if (before && current) return { ...fresh, messages: mergeById(fresh.messages, current.messages), expanded: true };
        if (current?.expanded) return { ...fresh, messages: mergeById(current.messages, fresh.messages)
          .sort((a, b) => a.occurred_at - b.occurred_at || a.id.localeCompare(b.id)), next: current.next, expanded: true };
        return fresh;
      });
    } catch (failure) {
      if (sequence === readSequence.current && !signal?.aborted) report(failure);
    }
  }, [data, id, report]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void refresh({ signal: controller.signal });
    const interval = poll ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh({ signal: controller.signal });
    }, 7000) : undefined;
    return () => { if (interval !== undefined) window.clearInterval(interval); controller.abort(); };
  }, [poll, refresh, visible]);

  useEffect(() => {
    const box = pane.current;
    if (!box || !scroll.current) return;
    if (scroll.current.bottom) box.scrollTop = box.scrollHeight;
    else if (scroll.current.height !== undefined) box.scrollTop += box.scrollHeight - scroll.current.height;
    scroll.current = null;
  }, [thread]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = reply.trim();
    if (!body || sending) return;
    clearError();
    paused.current = true;
    setSending(true);
    setReplyStatus('');
    const input = lastDraft.current?.body === body ? lastDraft.current : { body, requestId: crypto.randomUUID() };
    lastDraft.current = input;
    try {
      const result = await data.reply(id, input);
      setReply('');
      lastDraft.current = null;
      if (result.status === 'sending' || result.status === 'unknown') {
        setReplyStatus('El envío está pendiente de confirmación. Revisa su estado antes de reenviar.');
      } else if (result.status === 'failed') {
        setReplyStatus('WhatsApp rechazó el envío. Revisa la conexión o el destinatario.');
      }
      await Promise.all([refresh({ end: true }), refreshInbox()]);
    } catch (failure) { report(failure); }
    finally { paused.current = false; setSending(false); }
  }

  async function simulate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = String(new FormData(event.currentTarget).get('body') ?? '');
    setDemoError('');
    setSimulating(true);
    try {
      await data.simulate(id, body);
      dialog.current?.close();
      await Promise.all([refresh({ end: true }), refreshInbox()]);
    } catch (failure) { setDemoError(errorMessage(failure)); }
    finally { setSimulating(false); }
  }

  async function more() {
    if (!thread?.next || paused.current) return;
    paused.current = true;
    setPaging(true);
    try { await refresh({ before: thread.next }); }
    finally { paused.current = false; setPaging(false); }
  }

  async function saveWork(changes: Partial<Omit<ConversationWorkInput, 'version'>>) {
    if (!data.updateWork || !thread || tracking || sending || paging) return;
    const { work } = thread.conversation;
    setTracking(true);
    setTrackingNotice('');
    clearError();
    try {
      const saved = await data.updateWork(id, { status: work.status, assigneeId: work.assignee?.id ?? null, version: work.version, ...changes });
      setThread(current => current && current.conversation.work.version <= saved.version
        ? { ...current, conversation: { ...current.conversation, work: saved,
          ...(changes.manualControl === false && { human_requested_at: null }) } } : current);
      await Promise.all([refresh(), refreshInbox()]);
      setTrackingNotice(changes.manualControl === true ? 'El equipo tomó el control de la conversación.' :
        changes.manualControl === false ? 'Conversación devuelta a la IA.' : 'Seguimiento actualizado.');
    } catch (failure) {
      report(failure);
      await refresh();
    } finally { setTracking(false); }
  }

  if (!thread) return <div className="empty-chat"><button type="button" className="back secondary" onClick={onBack}>Volver</button><p role="status">Cargando conversación…</p></div>;
  const { conversation, messages, canReply, next } = thread;
  const name = conversation.contact_name || contactLabel(conversation);
  const note = canReply ? replyStatus : 'La ventana de 24 horas cerró. Espera un mensaje del contacto.';

  return <div className="chat-panel">
    <header className="chat-header">
      <button type="button" className="back secondary" onClick={onBack}>Volver</button>
      <div className="avatar" aria-hidden="true">{initials(name)}</div>
      <div className="chat-person"><h2>{name}</h2><span>{contactLabel(conversation)}</span></div>
      {demo && <button className="secondary" type="button" onClick={() => { setDemoError(''); dialog.current?.showModal(); }}>Simular mensaje</button>}
    </header>
    {showTracking && <ConversationTracking work={conversation.work} team={team} busy={tracking || sending || paging} notice={trackingNotice}
      needsAttention={conversation.human_requested_at !== null} onChange={saveWork} />}
    {conversation.human_requested_at !== null && <p className="handoff">Esta conversación requiere atención del equipo.</p>}
    <div className="messages" role="log" aria-label="Historial de la conversación" tabIndex={0} ref={pane}>
      {next && <button type="button" className="secondary more" disabled={paging || sending} onClick={() => void more()}>Ver anteriores</button>}
      <div id="message-list">{messages.map(message => <ChatMessage key={message.id} message={message} />)}</div>
    </div>
    {!scope && <form className="composer" onSubmit={send}>
      {note && <p id="reply-status" role="status">{note}</p>}
      <div className="reply-row">
        <label className="sr-only" htmlFor="reply">Tu respuesta</label>
        <textarea id="reply" placeholder="Escribe tu respuesta…" rows={2} maxLength={4096} required value={reply}
          onChange={event => setReply(event.target.value)} disabled={!canReply} readOnly={sending} />
        <button className="primary" disabled={!canReply || sending || paging}>Enviar</button>
      </div>
    </form>}
    {demo && <dialog ref={dialog}>
      <form onSubmit={simulate}>
        <h2>Simular mensaje entrante</h2>
        <label>Mensaje del contacto<textarea name="body" rows={3} maxLength={4096} required defaultValue="Hola, ¿puedo hablar con una persona?" /></label>
        {demoError && <p className="error" role="alert">{demoError}</p>}
        <div className="dialog-actions"><button className="secondary" type="button" onClick={() => dialog.current?.close()}>Cancelar</button>
          <button className="primary" disabled={simulating}>Recibir mensaje</button></div>
      </form>
    </dialog>}
  </div>;
}

function ConversationTracking({ work, team, busy, notice, needsAttention, onChange }: {
  work: ConversationWork; team: InboxTeam | null; busy: boolean; notice: string; needsAttention: boolean;
  onChange: (input: Partial<Omit<ConversationWorkInput, 'version'>>) => Promise<void>;
}) {
  const assigneeId = work.assignee?.id ?? '';
  const canEdit = team && (team.owner || !assigneeId || team.viewerId === assigneeId);
  const canReturnToAi = work.manualControl || needsAttention;

  return <section className="conversation-tracking" aria-label="Seguimiento de conversación">
    {canEdit ? <>
      <label>Estado
        <select value={work.status} disabled={busy} onChange={event => void onChange({ status: event.target.value as ConversationStatus })}>
          {conversationStatuses.map(value => <option key={value} value={value}>{conversationStatusLabels[value]}</option>)}
        </select>
      </label>
      <label>Responsable
        <select value={assigneeId} disabled={busy} onChange={event => void onChange({ assigneeId: event.target.value || null })}>
          <option value="">Sin asignar</option>
          {team.members.map(member => <option key={member.id} value={member.id}>{member.id === team.viewerId ? `Yo · ${member.email}` : member.email}</option>)}
          {work.assignee && !team.members.some(member => member.id === assigneeId) &&
            <option value={assigneeId} disabled>{work.assignee.email}</option>}
        </select>
      </label>
    </> : <>
      <span className={`work-status work-${work.status}`}>{conversationStatusLabels[work.status]}</span>
      <span className="tracking-assignee">{work.assignee?.email ?? 'Sin asignar'}</span>
    </>}
    {work.statusChangedAt !== null && <small>Estado actualizado el <time dateTime={new Date(work.statusChangedAt).toISOString()}>{fullDate.format(work.statusChangedAt)}</time></small>}
    {(canEdit || work.manualControl) && <div className="conversation-controls" role="group" aria-label="Control de respuestas">
      {work.manualControl && <span className="pill demo">Atención manual</span>}
      {canEdit && canReturnToAi && <button className="primary" type="button" disabled={busy}
        onClick={() => void onChange({ manualControl: false })}>Devolver conversación a la IA</button>}
      {canEdit && !work.manualControl && <button className="secondary" type="button" disabled={busy}
        onClick={() => void onChange({ manualControl: true })}>Tomar el control de la conversación</button>}
    </div>}
    <span className="sr-only" role="status">{busy ? 'Actualizando conversación…' : notice}</span>
  </section>;
}

function ChatMessage({ message }: { message: Message }) {
  return <div className={`message ${message.direction}`}>
    {message.kind === 'audio' && message.body && <small>Transcripción de audio</small>}
    <p><LinkedText text={message.body || media[message.kind] || 'Mensaje sin texto'} /></p>
    <time dateTime={new Date(message.occurred_at).toISOString()}>{[message.author === 'ai' ? 'IA' : '', fullDate.format(message.occurred_at), delivery[message.status]].filter(Boolean).join(' · ')}</time>
  </div>;
}
