import type { DemoScenario } from '../demo-scenarios.ts';
import type { AssistantMessage, AssistantReply, ConversationSummary, Message } from '../types.ts';
import { wantsPerson } from '../whatsapp-handoff.ts';
import { foldInboxSearch, phoneSearchTerm } from '../inbox-search.ts';
import type { InboxSource } from './inbox.ts';

interface DemoConversation {
  conversation: ConversationSummary;
  messages: Message[];
}

export function createDemoInbox(scenario: DemoScenario): InboxSource {
  const now = Date.now();
  const threads = new Map<string, DemoConversation>();

  for (const [index, fixture] of scenario.conversations.entries()) {
    const id = [scenario.id, index].join('-');
    const lastMessage = now - fixture.minutes * 60_000;
    threads.set(id, {
      conversation: {
        id, contact: fixture.contact, contact_name: fixture.name, contact_phone: fixture.contact, contact_username: null,
        last_message_at: lastMessage, human_requested_at: fixture.pending ? lastMessage : null, preview: fixture.texts.at(-1) ?? null,
        work: { status: 'open', assignee: null, statusChangedAt: null, version: 0, manualControl: false },
      },
      messages: fixture.texts.map((body, index) => ({
        id: [id, 'fixture', index].join('-'), body, kind: 'text', author: 'human',
        direction: index % 2 ? 'out' : 'in', status: index % 2 ? 'delivered' : 'received',
        occurred_at: lastMessage - (fixture.texts.length - index - 1) * 60_000,
      })),
    });
  }

  function find(id: string) {
    const thread = threads.get(id);
    if (!thread) throw new Error('La conversación de ejemplo no existe.');
    return thread;
  }

  function append(thread: DemoConversation, message: Message) {
    thread.messages.push(message);
    const { conversation } = thread;
    conversation.preview = message.body;
    conversation.last_message_at = message.occurred_at;
    if (message.direction === 'out') conversation.human_requested_at = null;
    else if (message.body && wantsPerson(message.body)) conversation.human_requested_at = message.occurred_at;
  }

  return {
    async page({ pending, search }) {
      const term = foldInboxSearch(search);
      const phone = phoneSearchTerm(search);
      const matches = (thread: DemoConversation) => {
        const { conversation, messages } = thread;
        return !term || foldInboxSearch(conversation.contact_name).includes(term) ||
          (phone && conversation.contact_phone?.includes(phone)) ||
          messages.some(message => foldInboxSearch(message.body ?? '').includes(term));
      };
      const all = [...threads.values()].map(({ conversation }) => ({ ...conversation }));
      const needsAttention = all.filter(row => row.human_requested_at !== null);
      const conversations = (pending ? needsAttention : all).filter(row => matches(find(row.id))).sort((a, b) => b.last_message_at - a.last_message_at);
      return { conversations, humanPending: needsAttention.length, next: null };
    },
    async thread(id) {
      const { conversation, messages } = find(id);
      return { conversation: { ...conversation }, messages: [...messages], canReply: true, next: null };
    },
    async reply(id, { body, requestId }) {
      const thread = find(id);
      const text = body.trim().slice(0, 4_096);
      if (!text) throw new Error('Escribe una respuesta para la conversación.');
      const existing = thread.messages.find(message => message.id === requestId);
      if (existing && existing.body !== text) throw new Error('Ese envío ya pertenece a otro texto.');
      if (!existing) append(thread, {
        id: requestId, body: text, kind: 'text', author: 'human', direction: 'out', status: 'delivered', occurred_at: Date.now(),
      });
      return { id: requestId, status: 'delivered' };
    },
    async simulate(id, body) {
      const thread = find(id);
      const text = body.trim().slice(0, 4_096);
      if (!text) throw new Error('Escribe un mensaje para la simulación.');
      append(thread, {
        id: crypto.randomUUID(), body: text, kind: 'text', author: 'human', direction: 'in', status: 'received', occurred_at: Date.now(),
      });
    },
  };
}

const normalize = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
const topics = { a: /\b(?:entreg\w*|envio\w*|cobertura|colonia)\b/, b: /\b(?:agend\w*|cita\w*|horario\w*|revis\w*)\b/ };

export function demoAnswer(scenario: DemoScenario, question: string, context: AssistantMessage[]): AssistantReply {
  if (wantsPerson(question)) return { reply: 'Claro, le pediría a alguien del equipo que continúe la conversación contigo.', handoff: true };
  const text = normalize(question);
  const { knowledge } = scenario;
  if (/\b(?:precio\w*|cuesta|costo\w*|cotiz\w*|cobran)\b/.test(text)) {
    return { reply: scenario.id === 'a'
      ? 'El precio depende del ramo y de la entrega. Compárteme tu presupuesto, la fecha y la colonia para que el equipo confirme el total.'
      : 'Las reparaciones se cotizan después del diagnóstico. ¿Qué marca, modelo y año es tu vehículo?', handoff: false };
  }
  if (/\b(?:servicios?|ofrecen|catalogo)\b/.test(text)) return { reply: knowledge.services, handoff: false };
  const previousQuestion = normalize([...context].reverse().find(message => message.direction === 'in')?.body ?? '');
  if (/\b(?:manana|hoy|disponibilidad|esta semana)\b/.test(text) && topics[scenario.id].test(previousQuestion)) {
    return { reply: 'El equipo tendría que confirmar la disponibilidad para esa fecha. ¿Qué horario te funciona?', handoff: true };
  }
  if (topics[scenario.id].test(text) && knowledge.faqs[0]) return { reply: knowledge.faqs[0].answer, handoff: false };
  if (/^[¡!¿?\s]*(?:hola|buenas|buenos dias|buenas tardes|gracias)[!?.\s]*$/.test(text)) {
    return { reply: '¡Hola! Puedo orientarte con los servicios del negocio. ¿Qué te gustaría saber?', handoff: false };
  }
  return { reply: 'Esa información tendría que confirmarla alguien del equipo. En una conversación de WhatsApp podría solicitar su ayuda.', handoff: true };
}
