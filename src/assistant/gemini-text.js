import { monitoredFetch, reportProviderFailure, reportProviderSuccess } from '../services/providers/http.js';

export async function generateGeminiText({ config, prompt, fetchImpl = globalThis.fetch, timeoutMs = 9000 }) {
  const apiKey = String(config?.geminiApiKey ?? '').trim();
  if (!apiKey || typeof fetchImpl !== 'function') return null;
  const model = String(config?.geminiModel ?? 'gemini-3.5-flash-lite');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 9000));
  try {
    const response = await monitoredFetch('gemini:' + model, fetchImpl,
      'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: String(prompt ?? '').slice(0, 1500) }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 180 },
        }),
      },
      { reportSuccess: false },
    );
    if (!response?.ok) {
      reportProviderFailure('gemini:' + model, { code: 'HTTP_ERROR', status: response?.status ?? null, retryable: response?.status === 429 || response?.status >= 500 });
      return null;
    }
    const payload = await response.json();
    const answer = payload?.candidates?.[0]?.content?.parts?.map((part) => part?.text ?? '').join('\n').trim();
    if (!answer) {
      reportProviderFailure('gemini:' + model, { code: 'INVALID_RESPONSE', status: response.status });
      return null;
    }
    reportProviderSuccess('gemini:' + model);
    return answer;
  } catch (error) {
    reportProviderFailure('gemini:' + model, {
      code: error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      retryable: true,
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
