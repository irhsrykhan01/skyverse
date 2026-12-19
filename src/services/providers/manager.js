import { createMakerProvider } from './makers.js';
import { createRemoveBgProvider } from './removebg.js';
import { createPublicDownloaderProvider } from './public-downloader.js';
import { createKeyedDownloaderProvider } from './keyed-downloader.js';

export function createProviderManager(config) {
  const makers = createMakerProvider({
    bratBaseUrl: config.bratBaseUrl,
  });

  const keyedDownloader = createKeyedDownloaderProvider({
    fastSaverApiKey: config.fastSaverApiKey,
    boxlandApiKey: config.boxlandApiKey,
  });

  const downloader = createPublicDownloaderProvider({
    baseUrl: config.downloaderBaseUrl,
    tikwmUrl: config.tikwmApiUrl,
    keyedProvider: keyedDownloader,
  });

  const removebg = createRemoveBgProvider({
    baseUrl: config.removeBgBaseUrl,
  });

  return Object.freeze({
    makers,
    downloader,
    removebg,
  });
}
