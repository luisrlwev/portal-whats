import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoInbox, demoAnswer } from '../src/client/guided-demo.ts';
import { demoScenarios } from '../src/demo-scenarios.ts';

test('la demo aísla los cambios y permite practicar atención manual con datos ficticios', async () => {
  const [florist, garage] = demoScenarios;
  const filters = { pending: false, search: '', status: '', assignment: '' };
  const inbox = createDemoInbox(florist);
  const sample = (await inbox.page(filters, null)).conversations[0];
  assert.equal(sample.contact_name, 'Mariana Ortega');
  assert.equal((await inbox.page({ ...filters, pending: true }, null)).humanPending, 1);

  const input = { body: 'Claro, te ayudamos a confirmar tu entrega.', requestId: 'respuesta-demo' };
  await inbox.reply(sample.id, input);
  await inbox.reply(sample.id, input);
  assert.equal((await inbox.page({ ...filters, pending: true }, null)).humanPending, 0);
  assert.equal((await inbox.thread(sample.id)).messages.filter(message => message.id === input.requestId).length, 1);
  await inbox.simulate(sample.id, '¿Puedo hablar con una persona?');
  assert.equal((await inbox.page({ ...filters, pending: true }, null)).conversations[0].id, sample.id);
  assert.equal((await inbox.page({ ...filters, search: 'presupuesto' }, null)).conversations.length, 0);
  assert.equal((await inbox.page({ ...filters, search: 'cumpleaños' }, null)).conversations[0].id, sample.id);

  const other = createDemoInbox(garage);
  assert.equal((await other.page(filters, null)).conversations[0].contact, sample.contact);
  await assert.rejects(other.thread(sample.id), /no existe/);
  const restarted = createDemoInbox(florist);
  assert.equal((await restarted.thread(sample.id)).messages.length, 3);
});

test('el asistente ofrece respuestas del negocio de ejemplo y muestra la derivación', () => {
  const [florist, garage] = demoScenarios;
  const question = florist.knowledge.faqs[0].question;
  const first = demoAnswer(florist, question, []);
  assert.deepEqual(first, { reply: florist.knowledge.faqs[0].answer, handoff: false });
  assert.equal(demoAnswer(garage, question, []).handoff, true);
  assert.equal(demoAnswer(florist, '¿Y cuánto cuesta?', []).handoff, false);
  const followUp = demoAnswer(florist, '¿Y para mañana?', [{ direction: 'in', body: question }, { direction: 'out', body: first.reply }]);
  assert.equal(followUp.handoff, true);
  assert.match(followUp.reply, /confirmar la disponibilidad/);
  assert.equal(demoAnswer(garage, 'Quiero hablar con una persona', []).handoff, true);
});
