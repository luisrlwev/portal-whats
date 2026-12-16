import type { KnowledgeContent } from './types.ts';

interface DemoThread {
  contact: string;
  name: string;
  texts: string[];
  minutes: number;
  pending?: boolean;
}

export interface DemoScenario {
  id: 'a' | 'b';
  name: string;
  knowledge: Pick<KnowledgeContent, 'services' | 'terms' | 'quoting' | 'faqs'>;
  conversations: DemoThread[];
}

export const demoScenarios: DemoScenario[] = [
  {
    id: 'a', name: 'Flor de Marea',
    knowledge: {
      services: 'Ramos de temporada, arreglos para eventos y entregas locales.',
      terms: 'Confirma disponibilidad y costo de entrega antes de aceptar el pedido.',
      quoting: 'Pregunta la fecha, la colonia de entrega y el presupuesto aproximado.',
      faqs: [{ question: '¿Hacen entregas?', answer: 'Sí, hacemos entregas locales. Compártenos tu colonia para confirmar la cobertura.' }],
    },
    conversations: [
      { contact: '12025550150', name: 'Mariana Ortega', pending: true, minutes: 4, texts: [
        'Hola, busco un ramo para el cumpleaños de mi mamá.',
        '¡Hola, Mariana! Sí podemos ayudarte. ¿Para qué día lo necesitas?',
        'Para mañana. ¿Puedo hablar con una persona para confirmar la entrega?',
      ] },
      { contact: '12025550151', name: 'Diego Rivas', minutes: 23, texts: ['¿Tienen flores blancas disponibles esta semana?'] },
      { contact: '12025550152', name: 'Renata Salas', minutes: 75, texts: ['Gracias, el arreglo llegó perfecto.'] },
    ],
  },
  {
    id: 'b', name: 'Taller Horizonte',
    knowledge: {
      services: 'Servicio preventivo, revisión de frenos y diagnóstico mecánico.',
      terms: 'Las reparaciones se cotizan después del diagnóstico.',
      quoting: 'Pregunta marca, modelo, año y qué problema presenta el vehículo.',
      faqs: [{ question: '¿Puedo agendar una revisión?', answer: 'Sí. Dinos qué vehículo tienes y qué horario te funciona.' }],
    },
    conversations: [
      { contact: '12025550150', name: 'Mariana Ortega', minutes: 6, texts: ['Hola, ¿tienen cita para revisar los frenos de mi coche?'] },
      { contact: '12025550153', name: 'Javier Ríos', pending: true, minutes: 36, texts: ['Necesito hablar con una persona para confirmar el diagnóstico.'] },
      { contact: '12025550154', name: 'Andrea Ruiz', minutes: 91, texts: ['¿Qué incluye el servicio preventivo?'] },
    ],
  },
];
