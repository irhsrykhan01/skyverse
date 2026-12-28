const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_RETRIES = 2;
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30_000;

const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let providerHttpObserver = null;
export function setProviderHttpObserver(observer) {
  providerHttpObserver = observer && typeof observer === 'object' ? observer : null;
}
function emitProviderEvent(type, event) {
  try {
    const result = providerHttpObserver?.[type]?.(event);
    if (result && typeof result.then === 'function') result.catch(() => {});
  } catch {
    // Observability must never interrupt a provider request.
  }
}
export function reportProviderFailure(provider, {
  code = 'PROVIDER_RESPONSE_ERROR',
  status = null,
  retryable = false,
} = {}) {
  emitProviderEvent('onFailure', {
    provider: String(provider ?? 'unknown'),
    code: String(code ?? 'PROVIDER_RESPONSE_ERROR'),
    status,
    retryable: Boolean(retryable),
  });
}

export function reportProviderSuccess(provider) {
  emitProviderEvent('onSuccess', { provider: String(provider ?? 'unknown') });
}

export async function monitoredFetch(provider, fetchImpl, input, options = {}, { reportSuccess = true } = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');
  try {
    const response = await fetchImpl(input, options);
    if (response?.ok === false) {
      const status = Number(response.status) || null;
      reportProviderFailure(provider, {
        code: 'HTTP_ERROR',
        status,
        retryable: status === 408 || status === 425 || status === 429 || (status !== null && status >= 500),
      });
    } else if (reportSuccess) {
      reportProviderSuccess(provider);
    }
    return response;
  } catch (error) {
    const timeout = error?.name === 'AbortError' || error?.name === 'TimeoutError';
    reportProviderFailure(provider, {
      code: timeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      status: null,
      retryable: true,
    });
    throw error;
  }
}

function header(headers, name) {
  try {
    return headers?.get?.(name) ?? null;
  } catch {
    return null;
  }
}

function retryAfterMs(value, now) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 5_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - now, 5_000)) : 0;
}

function transientStatus(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function transientError(error) {
  if (error?.retryable === true) return true;
  if (error?.retryable === false) return false;
  if (Number.isInteger(error?.status)) return transientStatus(error.status);
  return error?.name === 'AbortError'
    || error?.name === 'TimeoutError'
    || error instanceof TypeError
    || /ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN|UND_ERR|fetch failed|socket hang up/i.test(String(error?.message ?? ''));
}

export class ProviderHttpError extends Error {
  constructor(message, {
    provider = 'unknown',
    code = 'PROVIDER_ERROR',
    status = null,
    retryable = false,
    retryAfterMs: retryDelay = 0,
    cause,
  } = {}) {
    super(String(message || 'Provider request failed.'), cause ? { cause } : undefined);
    this.name = 'ProviderHttpError';
    this.provider = provider;
    this.code = code;
    this.status = status;
    this.retryable = Boolean(retryable);
    this.retryAfterMs = Math.max(0, Number(retryDelay) || 0);
  }
}

async function readBoundedBody(response, maxBytes) {
  const declaredLength = Number(header(response.headers, 'content-length') ?? 0);
  if (declaredLength > maxBytes) {
    await response.body?.cancel?.().catch?.(() => {});
    throw new ProviderHttpError('Provider response exceeds the configured size limit.', {
      code: 'RESPONSE_TOO_LARGE',
      retryable: false,
    });
  }

  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ProviderHttpError('Provider response exceeds the configured size limit.', {
            code: 'RESPONSE_TOO_LARGE',
            retryable: false,
          });
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) {
    throw new ProviderHttpError('Provider response exceeds the configured size limit.', {
      code: 'RESPONSE_TOO_LARGE',
      retryable: false,
    });
  }
  return buffer;
}

function parseJson(buffer, provider, status) {
  if (!buffer.length) {
    throw new ProviderHttpError('Provider returned an empty response.', {
      provider,
      code: 'EMPTY_RESPONSE',
      status,
      retryable: false,
    });
  }

  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (cause) {
    throw new ProviderHttpError('Provider returned invalid JSON.', {
      provider,
      code: 'INVALID_JSON',
      status,
      retryable: false,
      cause,
    });
  }
}

function makeCircuitError(provider, cooldownMs) {
  return new ProviderHttpError(`Provider ${provider} is temporarily paused after repeated failures.`, {
    provider,
    code: 'CIRCUIT_OPEN',
    retryable: true,
    retryAfterMs: cooldownMs,
  });
}

export function createProviderHttpClient({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  retries = DEFAULT_RETRIES,
  failureThreshold = DEFAULT_FAILURE_THRESHOLD,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  sleep = sleepDefault,
  now = Date.now,
  random = Math.random,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');

  const circuits = new Map();

  function getCircuit(provider) {
    if (!circuits.has(provider)) {
      circuits.set(provider, { failures: 0, openUntil: 0, probeInFlight: false });
    }
    return circuits.get(provider);
  }

  async function request(providerName, url, options = {}) {
    const provider = String(providerName || 'unknown');
    const state = getCircuit(provider);
    const currentTime = now();

    if (state.openUntil > currentTime) throw makeCircuitError(provider, state.openUntil - currentTime);

    const isProbe = state.openUntil > 0 && state.openUntil <= currentTime;
    if (isProbe && state.probeInFlight) throw makeCircuitError(provider, cooldownMs);
    if (isProbe) state.probeInFlight = true;

    const retryCount = Math.max(0, Math.min(3, Number.isInteger(options.retries) ? options.retries : retries));
    const requestTimeout = Math.max(1_000, Number(options.timeoutMs) || timeoutMs);
    const responseLimit = Math.max(1_024, Number(options.maxBytes) || maxResponseBytes);
    const responseType = options.responseType ?? 'json';
    const method = String(options.method ?? 'GET').toUpperCase();
    const retryAllowed = options.retry !== false
      && (['GET', 'HEAD', 'OPTIONS'].includes(method) || options.retryUnsafe === true);
    let lastError = null;

    try {
      for (let attempt = 0; attempt <= (retryAllowed ? retryCount : 0); attempt += 1) {
        const requestController = new AbortController();
        const requestTimer = setTimeout(() => {
          const timeoutError = new Error('Provider request timed out.');
          timeoutError.name = 'TimeoutError';
          requestController.abort(timeoutError);
        }, requestTimeout);
        const abortFromCaller = () => requestController.abort(options.signal?.reason);
        if (options.signal?.aborted) abortFromCaller();
        else options.signal?.addEventListener('abort', abortFromCaller, { once: true });

        try {
          const response = await fetchImpl(url, {
            method,
            headers: options.headers,
            body: options.body,
            redirect: options.redirect ?? 'error',
            signal: requestController.signal,
          });

          const buffer = await readBoundedBody(response, responseLimit);
          const status = Number(response.status) || 0;
          if (!response.ok) {
            const retryDelay = retryAfterMs(header(response.headers, 'retry-after'), now());
            throw new ProviderHttpError(
              `Provider request failed with HTTP ${status}.`,
              {
                provider,
                code: 'HTTP_ERROR',
                status,
                retryable: transientStatus(status),
                retryAfterMs: retryDelay,
              },
            );
          }

          const contentType = String(header(response.headers, 'content-type') ?? '').toLowerCase();
          let data;
          if (responseType === 'buffer') {
            if (options.expectedContentType && !contentType.startsWith(options.expectedContentType)) {
              throw new ProviderHttpError('Provider returned an unexpected content type.', {
                provider,
                code: 'INVALID_CONTENT_TYPE',
                status,
                retryable: false,
              });
            }
            data = buffer;
          } else if (responseType === 'auto' && /^(image|video|audio)\//.test(contentType)) {
            data = buffer;
          } else {
            data = parseJson(buffer, provider, status);
          }

          if (typeof options.validate === 'function' && !options.validate(data, response)) {
            throw new ProviderHttpError('Provider returned an unexpected response shape.', {
              provider,
              code: 'INVALID_RESPONSE',
              status,
              retryable: false,
            });
          }

          state.failures = 0;
          state.openUntil = 0;
          emitProviderEvent('onSuccess', { provider });
          return Object.freeze({ data, contentType, status, headers: response.headers });
        } catch (error) {
          lastError = error instanceof ProviderHttpError
            ? error
            : new ProviderHttpError('Provider request failed due to a network or timeout error.', {
              provider,
              code: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR',
              retryable: transientError(error),
              cause: error,
            });

          const canRetry = retryAllowed && !options.signal?.aborted
            && transientError(lastError) && attempt < retryCount;
          if (!canRetry) break;

          const exponential = Math.min(3_000, 350 * (2 ** attempt));
          const jitter = Math.floor(Math.max(0, Math.min(1, random())) * 250);
          await sleep(Math.min(5_000, Math.max(lastError.retryAfterMs || 0, exponential + jitter)));
        } finally {
          clearTimeout(requestTimer);
          options.signal?.removeEventListener('abort', abortFromCaller);
        }
      }

      if (transientError(lastError)) {
        state.failures += 1;
        if (state.failures >= Math.max(1, failureThreshold)) {
          state.openUntil = now() + Math.max(1_000, cooldownMs);
        }
      } else if (isProbe) {
        state.failures = 0;
        state.openUntil = 0;
      }

      const finalError = lastError ?? new ProviderHttpError('Provider request failed.', { provider });
      if (!options.signal?.aborted) {
        emitProviderEvent('onFailure', {
          provider, code: finalError.code ?? 'PROVIDER_ERROR',
          status: finalError.status, retryable: finalError.retryable,
        });
      }
      throw finalError;
    } finally {
      if (isProbe) state.probeInFlight = false;
    }
  }

  async function requestJson(provider, url, options = {}) {
    const result = await request(provider, url, { ...options, responseType: 'json' });
    return result.data;
  }

  async function requestBuffer(provider, url, options = {}) {
    return request(provider, url, { ...options, responseType: 'buffer' });
  }

  function getStatus() {
    const timestamp = now();
    return [...circuits.entries()].map(([provider, state]) => Object.freeze({
      provider,
      state: state.openUntil > timestamp
        ? 'open'
        : state.openUntil > 0
          ? 'half-open'
          : 'closed',
      failures: state.failures,
      retryInMs: Math.max(0, state.openUntil - timestamp),
      probeInFlight: Boolean(state.probeInFlight),
    }));
  }

  function resetProvider(providerName) {
    const name = String(providerName ?? '');
    if (!circuits.has(name)) return false;
    circuits.delete(name);
    return true;
  }
  function resetAll() {
    const count = circuits.size;
    circuits.clear();
    return count;
  }
  return Object.freeze({ request, requestJson, requestBuffer, getStatus, resetProvider, resetAll });
}
