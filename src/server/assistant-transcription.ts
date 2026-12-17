import type { AssistantJob } from './assistant-jobs.ts';
import type { assistantUsage } from './assistant-usage.ts';
import { objectFields } from './types.ts';

const transcriptionModel = 'gpt-transcribe';

export function createTranscriber(apiKey: string, usage: ReturnType<typeof assistantUsage>, fetcher: typeof fetch = fetch) {
  return async function transcribe(job: AssistantJob, audio: File, signal: AbortSignal) {
    const form = new FormData();
    form.set('file', audio);
    form.set('model', transcriptionModel);
    signal.throwIfAborted();
    const usageId = await usage.start({ source: 'automatic', job }, transcriptionModel, 'transcription');
    const response = await fetcher('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', redirect: 'error', signal, headers: { authorization: `Bearer ${apiKey}` }, body: form,
    });
    if (!response.ok) throw new Error('OpenAI no pudo transcribir el audio.');
    const result = objectFields(await response.json());
    try { await usage.recordTranscription(usageId, result); }
    catch { console.error('No se pudo guardar el costo de la transcripción.'); }
    const text = typeof result.text === 'string' ? result.text.replaceAll('\0', '').trim() : '';
    if (!text || text.length > 16_000) throw new Error('El audio no produjo una transcripción utilizable.');
    return text;
  };
}
