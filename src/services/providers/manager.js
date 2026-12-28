import { createMakerProvider } from './makers.js';
import { createRemoveBgProvider } from './removebg.js';
import { createPublicDownloaderProvider } from './public-downloader.js';
import { createKeyedDownloaderProvider } from './keyed-downloader.js';
import { setProviderHttpObserver } from './http.js';

export function createProviderManager(config, { apiWatchdog = null } = {}) {
  setProviderHttpObserver({
    onFailure: (event) => apiWatchdog?.recordFailure?.(event),
    onSuccess: (event) => apiWatchdog?.recordSuccess?.(event),
  });
  const makers = createMakerProvider({ bratBaseUrl: config.bratBaseUrl });
  const keyedDownloader = createKeyedDownloaderProvider({
    fastSaverApiKey: config.fastSaverApiKey,
    boxlandApiKey: config.boxlandApiKey,
  });
  const downloader = createPublicDownloaderProvider({
    baseUrl: config.downloaderBaseUrl,
    tikwmUrl: config.tikwmApiUrl,
    keyedProvider: keyedDownloader,
  });
  const removebg = createRemoveBgProvider({ baseUrl: config.removeBgBaseUrl });
  const groups = { makers, downloader, removebg };

  function getStatus() {
    return Object.entries(groups).flatMap(([category, provider]) =>
      (provider.getStatus?.() ?? []).map((row) => ({
        ...row,
        provider: category + ':' + row.provider,
      })),
    );
  }
  function resetProvider(name) {
    const value = String(name ?? '').trim();
    const separator = value.indexOf(':');
    if (separator <= 0) return false;
    const category = value.slice(0, separator);
    const providerName = value.slice(separator + 1);
    return Boolean(groups[category]?.resetProvider?.(providerName));
  }
  function resetAll() {
    return Object.values(groups).reduce(
      (total, provider) => total + Number(provider.resetAll?.() ?? 0), 0,
    );
  }

  const manager = { makers, downloader, removebg };
  Object.defineProperties(manager, {
    getStatus: { value: getStatus, enumerable: false },
    resetProvider: { value: resetProvider, enumerable: false },
    resetAll: { value: resetAll, enumerable: false },
  });
  return Object.freeze(manager);
}
