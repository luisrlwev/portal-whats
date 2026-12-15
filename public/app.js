const $ = id => document.getElementById(id);
const state = { session: null, page: 'inbox', pending: false, active: null, list: null, thread: null, knowledge: null, generation: 0 };
const clock = new Intl.DateTimeFormat('es-MX', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short' });
const fullDate = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const delivery = { received: '', sending: 'En proceso', unknown: 'Sin confirmación', accepted: 'Aceptado', sent: 'Enviado',
  delivered: 'Entregado', read: 'Leído', failed: 'Rechazado' };
const media = { image: 'Imagen', audio: 'Audio', video: 'Video', document: 'Documento', sticker: 'Sticker',
  location: 'Ubicación', contacts: 'Contacto', interactive: 'Mensaje interactivo' };
const mobile = matchMedia('(max-width: 580px)');

function alertText(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

async function api(path, method = 'GET', input) {
  const response = await fetch(`/api${path}`, method === 'GET' ? {} : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input ?? {}),
  });
  const payload = await response.json();
  if (!response.ok) {
    if (response.status === 401 && state.session) showLogin('Tu sesión terminó. Vuelve a ingresar.');
    throw new Error(payload.error);
  }
  return payload;
}

async function busy(button, action, errorTarget = 'portal-error') {
  if (button.disabled) return;
  button.disabled = true;
  alertText(errorTarget, '');
  try { await action(); }
  catch (error) { if (errorTarget !== 'portal-error' || state.session) alertText(errorTarget, error.message); }
  finally { button.disabled = false; }
}

function showLogin(message = '') {
  Object.assign(state, { session: null, page: 'inbox', pending: false, active: null, list: null, thread: null,
    knowledge: null, generation: state.generation + 1, reply: null, sending: false });
  $('portal').hidden = true;
  $('login-view').hidden = false;
  $('login-form').reset();
  $('knowledge-form').reset();
  for (const id of ['conversation-list', 'message-list', 'faq-list', 'business', 'account', 'phone', 'chat-name', 'chat-contact']) $(id).replaceChildren();
  $('reply').value = '';
  $('reply').readOnly = false;
  if ($('demo-dialog').open) $('demo-dialog').close();
  alertText('login-error', message);
}

function initials(label) {
  return label.trim().split(/\s+/).slice(0, 2).map(part => /\p{L}/u.test(part[0] ?? '') ? part[0] : '').join('').toUpperCase() || '#';
}

function dateLabel(timestamp) {
  const date = new Date(timestamp);
  return date.toDateString() === new Date().toDateString() ? clock.format(date) : day.format(date);
}

function conversationPath(id = state.active) {
  return `/conversations/${id}`;
}

function contactLabel(row) {
  if (row.contact_username) return `@${row.contact_username}`;
  return row.contact_phone ? `+${row.contact_phone}` : 'Contacto de WhatsApp';
}

function paintList() {
  if (!state.list) return;
  $('pending-count').textContent = state.list.humanPending;
  $('more-conversations').hidden = !state.list.next;
  const list = state.list.conversations.map(row => {
    const name = row.contact_name || contactLabel(row);
    const button = element('button', 'conversation');
    button.type = 'button';
    button.dataset.id = row.id;
    if (row.id === state.active) button.setAttribute('aria-current', 'true');
    const avatar = element('span', 'avatar', initials(name));
    avatar.setAttribute('aria-hidden', 'true');
    const info = element('span', 'summary');
    const head = element('span', 'summary-head');
    head.append(element('strong', '', name), element('time', '', dateLabel(row.last_message_at)));
    info.append(head, element('span', 'preview', row.preview || 'Conversación de WhatsApp'));
    if (row.human_requested_at) info.append(element('span', 'priority', 'Solicitó atención humana'));
    button.append(avatar, info);
    return button;
  });
  const focused = document.activeElement?.dataset.id;
  $('conversation-list').replaceChildren(...(list.length ? list : [element('p', 'inbox-empty',
    state.pending ? 'No hay solicitudes de atención pendientes.' : 'Los mensajes de tu número de WhatsApp aparecerán aquí.')]));
  list.find(button => focused && button.dataset.id === focused)?.focus({ preventScroll: true });
}

function mergeById(first, second) {
  return [...new Map([...first, ...second].map(row => [row.id, row])).values()];
}

let inboxSequence = 0;
let threadSequence = 0;
async function refreshList({ older = false } = {}) {
  const sequence = ++inboxSequence;
  const generation = state.generation;
  const query = new URLSearchParams({ pending: state.pending ? '1' : '0' });
  if (older && state.list?.next) query.set('before', state.list.next);
  const fresh = await api(`/conversations?${query}`);
  if (generation !== state.generation || sequence !== inboxSequence) return;
  if (older) {
    fresh.conversations = mergeById(state.list.conversations, fresh.conversations);
    fresh.expanded = true;
  } else if (state.list?.expanded) {
    const boundary = fresh.conversations.at(-1);
    const olderRows = state.list.conversations.filter(row => boundary && (row.last_message_at < boundary.last_message_at ||
      (row.last_message_at === boundary.last_message_at && row.id < boundary.id)) && (!state.pending || row.id !== state.active || state.thread?.conversation.human_requested_at));
    if (fresh.next) {
      fresh.conversations = mergeById(fresh.conversations, olderRows);
      fresh.next = state.list.next;
      fresh.expanded = true;
    }
  }
  if (JSON.stringify(state.list) !== JSON.stringify(fresh)) {
    state.list = fresh;
    paintList();
  }
  if (!state.active && !mobile.matches && !state.pending && fresh.conversations[0]) await openChat(fresh.conversations[0].id);
}

function paintThread({ older = false, forceScroll = false } = {}) {
  const { conversation, messages, canReply, next } = state.thread;
  const title = conversation.contact_name || contactLabel(conversation);
  $('chat-name').textContent = title;
  $('chat-contact').textContent = contactLabel(conversation);
  $('chat-avatar').textContent = initials(title);
  $('chat-handoff').hidden = !conversation.human_requested_at;
  $('chat-empty').hidden = true;
  $('chat-panel').hidden = false;
  $('inbox-view').classList.add('chat-open');
  $('simulate').hidden = !state.session.demo;
  $('reply').disabled = !canReply;
  $('reply-form').querySelector('button').disabled = !canReply || Boolean(state.sending);
  alertText('reply-status', canReply ? state.replyNote ?? '' : 'La ventana de 24 horas cerró. Espera un mensaje del contacto.');
  const pane = $('message-log');
  const heightBefore = pane.scrollHeight;
  const atBottom = heightBefore - pane.scrollTop - pane.clientHeight < 60;
  $('more-messages').hidden = !next;
  $('message-list').replaceChildren(...messages.map(message => {
    const item = element('div', `message ${message.direction}`);
    const text = element('p', '', message.body || media[message.kind] || 'Mensaje sin texto');
    const time = element('time', '', [fullDate.format(message.occurred_at), delivery[message.status]].filter(Boolean).join(' · '));
    time.dateTime = new Date(message.occurred_at).toISOString();
    item.append(text, time);
    return item;
  }));
  if (older) pane.scrollTop += pane.scrollHeight - heightBefore;
  else if (atBottom || forceScroll) pane.scrollTop = pane.scrollHeight;
}

async function refreshThread({ older = false, forceScroll = false } = {}) {
  if (!state.active) return;
  const id = state.active;
  const sequence = ++threadSequence;
  const generation = state.generation;
  const suffix = older && state.thread?.next ? `?before=${encodeURIComponent(state.thread.next)}` : '';
  const fresh = await api(`${conversationPath(id)}${suffix}`);
  if (state.active !== id || generation !== state.generation || sequence !== threadSequence) return;
  if (older) {
    fresh.messages = mergeById(fresh.messages, state.thread.messages);
    fresh.expanded = true;
  } else if (state.thread?.expanded) {
    fresh.messages = mergeById(state.thread.messages, fresh.messages).sort((a, b) => a.occurred_at - b.occurred_at || a.id.localeCompare(b.id));
    fresh.next = state.thread.next;
    fresh.expanded = true;
  }
  if (JSON.stringify(state.thread) !== JSON.stringify(fresh) || forceScroll) {
    state.thread = fresh;
    paintThread({ older, forceScroll });
  }
}

function closeChat() {
  state.active = null;
  state.thread = null;
  state.reply = null;
  state.replyNote = '';
  $('reply').value = '';
  $('chat-panel').hidden = true;
  $('chat-empty').hidden = false;
  $('inbox-view').classList.remove('chat-open');
}

async function openChat(id) {
  if (id === state.active && state.thread) return;
  closeChat();
  state.active = id;
  paintList();
  alertText('portal-error', '');
  await refreshThread({ forceScroll: true });
}

function makeFaq({ question = '', answer = '' } = {}) {
  const row = element('div', 'faq');
  const questionLabel = element('label', '', 'Pregunta');
  const input = element('input');
  Object.assign(input, { maxLength: 180, value: question, required: true });
  questionLabel.append(input);
  const answerLabel = element('label', '', 'Respuesta');
  const textarea = element('textarea');
  Object.assign(textarea, { rows: 2, maxLength: 500, value: answer, required: true });
  answerLabel.append(textarea);
  const remove = element('button', 'secondary', 'Quitar pregunta');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    row.remove();
    $('add-faq').disabled = false;
    $('add-faq').focus();
  });
  row.append(questionLabel, answerLabel, remove);
  return row;
}

const knowledgeFields = ['services', 'terms', 'quoting', 'tone', 'humanSupport'];
async function showPage(page) {
  state.page = page;
  const inbox = page === 'inbox';
  $('inbox-view').hidden = !inbox;
  $('knowledge-view').hidden = inbox;
  $('nav-inbox').removeAttribute('aria-current');
  $('nav-knowledge').removeAttribute('aria-current');
  $(inbox ? 'nav-inbox' : 'nav-knowledge').setAttribute('aria-current', 'page');
  $('page-title').textContent = inbox ? 'Conversaciones' : 'Base de conocimiento';
  $('page-description').textContent = inbox ? 'Recibe y responde los mensajes de tu negocio.' : 'Consulta y actualiza la guía que usa tu equipo para responder.';
  alertText('portal-error', '');
  if (inbox) return refreshList();
  if (state.knowledge) return;
  $('knowledge-form').hidden = true;
  const generation = state.generation;
  const knowledge = await api('/knowledge');
  if (generation !== state.generation) return;
  state.knowledge = knowledge;
  for (const key of knowledgeFields) $('knowledge-form').elements[key].value = knowledge.content[key];
  $('faq-list').replaceChildren(...knowledge.content.faqs.map(makeFaq));
  $('add-faq').disabled = knowledge.content.faqs.length >= 20;
  $('knowledge-status').textContent = '';
  $('knowledge-form').hidden = false;
}

async function enter(session) {
  state.session = session;
  $('business').textContent = session.name;
  $('account').textContent = session.email;
  $('phone').textContent = session.displayPhone;
  $('demo-mode').hidden = !session.demo;
  $('all').setAttribute('aria-pressed', 'true');
  $('pending').setAttribute('aria-pressed', 'false');
  closeChat();
  $('login-view').hidden = true;
  $('portal').hidden = false;
  await showPage('inbox');
}

const report = error => { if (state.session) alertText('portal-error', error.message); };
$('login-form').addEventListener('submit', event => {
  event.preventDefault();
  busy(event.submitter, async () => {
    await api('/login', 'POST', Object.fromEntries(new FormData(event.target)));
    event.target.reset();
    const session = await api('/session');
    await enter(session).catch(report);
  }, 'login-error');
});
$('demo-accounts').addEventListener('click', event => {
  const email = event.target.dataset.demo;
  if (!email) return;
  const form = $('login-form');
  form.elements.email.value = email;
  form.elements.password.value = email === 'flores@piloto.example' ? 'Flores-Piloto-2026!' : 'Taller-Piloto-2026!';
  form.requestSubmit(form.querySelector('button'));
});
$('logout').onclick = () => busy($('logout'), async () => { await api('/logout', 'POST'); showLogin(); });
$('nav-inbox').onclick = () => showPage('inbox').catch(report);
$('nav-knowledge').onclick = () => showPage('knowledge').catch(report);

for (const id of ['all', 'pending']) $(id).onclick = () => {
  if (state.pending === (id === 'pending')) return;
  state.pending = id === 'pending';
  state.list = null;
  $('conversation-list').replaceChildren();
  $('all').setAttribute('aria-pressed', String(!state.pending));
  $('pending').setAttribute('aria-pressed', String(state.pending));
  refreshList().catch(report);
};
$('conversation-list').onclick = event => {
  const id = event.target.closest('button')?.dataset.id;
  if (id) openChat(id).catch(report);
};
$('back').onclick = () => { closeChat(); paintList(); $('all').focus(); };
$('more-conversations').onclick = () => busy($('more-conversations'), () => refreshList({ older: true }));
$('more-messages').onclick = () => busy($('more-messages'), () => refreshThread({ older: true }));

$('reply-form').addEventListener('submit', event => {
  event.preventDefault();
  const id = state.active;
  const body = $('reply').value.trim();
  if (!id || !body || state.sending) return;
  const generation = state.generation;
  busy(event.submitter, async () => {
    const input = state.reply?.body === body ? state.reply : { body, requestId: crypto.randomUUID() };
    state.reply = input;
    state.sending = true;
    $('reply').readOnly = true;
    try {
      const result = await api(`${conversationPath(id)}/messages`, 'POST', input);
      if (generation !== state.generation) return;
      if (state.active === id) {
        $('reply').value = '';
        state.reply = null;
        state.replyNote = ['sending', 'unknown'].includes(result.status) ? 'El envío está pendiente de confirmación. Revisa su estado antes de reenviar.' :
          result.status === 'failed' ? 'WhatsApp rechazó el envío. Revisa la conexión o el destinatario.' : '';
        await refreshThread({ forceScroll: true });
      }
      await refreshList();
    } finally {
      if (generation === state.generation) {
        state.sending = false;
        $('reply').readOnly = false;
      }
    }
  });
});

$('simulate').onclick = () => { alertText('demo-error', ''); $('demo-dialog').showModal(); };
$('cancel-demo').onclick = () => $('demo-dialog').close();
$('demo-form').addEventListener('submit', event => {
  event.preventDefault();
  busy(event.submitter, async () => {
    await api(`${conversationPath()}/simulate`, 'POST', { body: event.target.elements.body.value });
    $('demo-dialog').close();
    await refreshThread({ forceScroll: true });
    await refreshList();
  }, 'demo-error');
});
$('add-faq').onclick = () => {
  const faq = makeFaq();
  $('faq-list').append(faq);
  $('add-faq').disabled = $('faq-list').children.length >= 20;
  faq.querySelector('input').focus();
};
$('knowledge-form').addEventListener('submit', event => {
  event.preventDefault();
  busy(event.submitter, async () => {
    const content = Object.fromEntries(knowledgeFields.map(key => [key, event.target.elements[key].value]));
    content.faqs = [...$('faq-list').children].map(row => ({ question: row.querySelector('input').value, answer: row.querySelector('textarea').value }));
    const generation = state.generation;
    const saved = await api('/knowledge', 'PUT', { version: state.knowledge.version, content });
    if (generation !== state.generation) return;
    state.knowledge = saved;
    $('knowledge-status').textContent = 'Cambios guardados.';
  });
});
$('knowledge-form').addEventListener('input', () => { $('knowledge-status').textContent = ''; });

setInterval(async () => {
  if (!state.session || state.page !== 'inbox' || document.visibilityState !== 'visible' || state.sending ||
      $('more-messages').disabled || $('more-conversations').disabled) return;
  try { await refreshThread(); await refreshList(); }
  catch (error) { report(error); }
}, 7000);

try {
  const mode = await api('/mode');
  $('demo-accounts').hidden = !mode.demo;
  try { await enter(await api('/session')); }
  catch (error) { if (state.session) report(error); else showLogin(); }
} catch (error) {
  alertText('boot-error', error.message);
}
