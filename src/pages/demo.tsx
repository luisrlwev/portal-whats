import Head from 'next/head';
import { useCallback, useRef, useState } from 'react';
import { errorMessage } from '../client/api.ts';
import { createDemoInbox, demoAnswer } from '../client/guided-demo.ts';
import { AssistantPreviewChat } from '../components/AssistantPreviewChat.tsx';
import { Inbox } from '../components/Inbox.tsx';
import { SiteLogo } from '../components/SiteLogo.tsx';
import { demoScenarios } from '../demo-scenarios.ts';
import type { DemoScenario } from '../demo-scenarios.ts';
import { portalLoginPath, siteName, siteOrigin } from '../site.ts';

const steps = [
  { title: 'Explora la bandeja', label: 'Bandeja', instruction: 'Abre una conversación. En Piden atención verás los contactos que solicitaron hablar con una persona.' },
  { title: 'Responde como parte del equipo', label: 'Atención manual', instruction: 'Abre un chat y pulsa Simular mensaje. Luego escribe una respuesta y pulsa Enviar. Si el contacto pidió hablar con una persona, la respuesta resuelve el pendiente.' },
  { title: 'Conversa con el asistente', label: 'Chat de prueba', instruction: 'Elige la primera pregunta sugerida y luego escribe «¿Y para mañana?». También puedes pedir hablar con una persona.' },
];

export default function GuidedDemoPage() {
  const [scenario, setScenario] = useState(demoScenarios[0]);
  const [revision, setRevision] = useState(0);

  return <>
    <Head>
      <title>{`Demo del asistente y la bandeja de WhatsApp | ${siteName}`}</title>
      <meta name="description" content="Explora la bandeja de WhatsApp, prueba las respuestas del asistente y practica la atención en equipo con datos ficticios y sin registro." />
      <link rel="canonical" href={`${siteOrigin}/demo`} />
    </Head>
    <DemoWorkspace key={`${scenario.id}-${revision}`} scenario={scenario}
      onChoose={setScenario} onReset={() => setRevision(value => value + 1)} />
  </>;
}

function DemoWorkspace({ scenario, onChoose, onReset }: {
  scenario: DemoScenario; onChoose: (scenario: DemoScenario) => void; onReset: () => void;
}) {
  const [step, setStep] = useState(0);
  const [inbox] = useState(() => createDemoInbox(scenario));
  const [error, setError] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const report = useCallback((failure: unknown) => setError(errorMessage(failure)), []);
  const clearError = useCallback(() => setError(''), []);
  const current = steps[step];
  const assistant = step === steps.length - 1;

  function navigate(index: number) {
    clearError();
    setStep(index);
    window.requestAnimationFrame(() => title.current?.focus());
  }

  return <div className="portal guided-demo">
    <aside className="sidebar">
      <SiteLogo className="sidebar-logo" />
      <label className="demo-business">Negocio de ejemplo
        <select value={scenario.id} onChange={event => {
          const selected = demoScenarios.find(item => item.id === event.target.value);
          if (selected) onChoose(selected);
        }}>
          {demoScenarios.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <nav aria-label="Pasos de la demo">
        {steps.map(({ label }, index) => <button key={label} type="button" aria-current={index === step ? 'step' : undefined}
          onClick={() => navigate(index)}>{label}</button>)}
      </nav>
      <div className="sidebar-footer"><a className="sidebar-link" href={portalLoginPath}>Iniciar sesión</a></div>
    </aside>
    <main className="workspace">
      <header className="workspace-header">
        <div><h1>Demo guiada</h1><p>Practica con datos ficticios. Los cambios se reinician al recargar o cambiar de negocio.</p></div>
        <button type="button" className="secondary" onClick={onReset}>Reiniciar demo</button>
      </header>
      <section className="demo-step" aria-labelledby="demo-step-title">
        <div>
          <p className="demo-progress">Paso {step + 1} de {steps.length}</p>
          <h2 id="demo-step-title" ref={title} tabIndex={-1}>{current.title}</h2>
          <p>{current.instruction}</p>
        </div>
        {!assistant && <button type="button" className="primary" onClick={() => navigate(step + 1)}>{steps[step + 1].label} →</button>}
      </section>
      {error && <p className="error notice" role="alert">{error}</p>}
      <Inbox visible={!assistant} demo scope="" report={report} clearError={clearError} source={inbox} />
      <div className="demo-assistant" hidden={!assistant}>
        <AssistantPreviewChat visible={assistant} report={report}
          ask={async (question, context) => demoAnswer(scenario, question, context)}
          description="El asistente da respuestas simuladas con la guía de este negocio de ejemplo."
          examples={[...scenario.knowledge.faqs.map(faq => faq.question), '¿Qué servicios ofrecen?', 'Quiero hablar con una persona']} />
        <section className="admin-card demo-knowledge" aria-labelledby="demo-knowledge-title">
          <h2 id="demo-knowledge-title">Guía de {scenario.name}</h2>
          <p>{scenario.knowledge.services}</p>
          {scenario.knowledge.faqs.map(({ question, answer }) => <div key={question}><strong>{question}</strong><p>{answer}</p></div>)}
        </section>
      </div>
    </main>
  </div>;
}
