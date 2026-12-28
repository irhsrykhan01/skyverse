import { defaults } from './defaults.js';

const clean = (value) => value?.trim() || undefined;
const toBoolean = (value, fallback) => {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
};

export function loadConfig(env = process.env) {
  const configuredDownloaderBase = clean(env.SOCIAL_DOWNLOADER_API_BASE_URL)
    ?? clean(env.DOWNLOADER_API_BASE_URL);
  const downloaderBaseUrl = configuredDownloaderBase
    && configuredDownloaderBase.replace(/\/+$/, '') !== 'https://btch-downloader-api-green.vercel.app'
    ? configuredDownloaderBase
    : defaults.downloaderBaseUrl;

  const sbeIntervalHours = Math.max(1, Math.min(168, Number.parseInt(clean(env.SBE_INTERVAL_HOURS) ?? '6', 10) || 6));

  return Object.freeze({
    nodeEnv: clean(env.NODE_ENV) ?? defaults.nodeEnv,
    botName: clean(env.BOT_NAME) ?? defaults.botName,
    prefix: clean(env.SKYVERSE_PREFIX) ?? defaults.prefix,
    ownerNumber: clean(env.OWNER_NUMBER) ?? null,
    adminNumbers: (clean(env.ADMIN_NUMBERS) ?? '').split(',').map((number) => number.replace(/\D/g, '')).filter((number) => number.length >= 8 && number.length <= 15),
    logLevel: clean(env.LOG_LEVEL) ?? defaults.logLevel,
    authPath: clean(env.AUTH_PATH) ?? defaults.authPath,
    databasePath: clean(env.DATABASE_PATH) ?? defaults.databasePath,
    apiWatchdogPath: clean(env.API_WATCHDOG_PATH) ?? defaults.apiWatchdogPath,
    bratBaseUrl: clean(env.BRAT_BASE_URL) ?? defaults.bratBaseUrl,
    removeBgBaseUrl: clean(env.REMOVE_BG_BASE_URL) ?? defaults.removeBgBaseUrl,
    downloaderBaseUrl,
    fastSaverApiKey: clean(env.FASTSAVER_API_KEY) ?? null,
    boxlandApiKey: clean(env.BOXLAND_API_KEY) ?? null,
    tikwmApiUrl: clean(env.TIKWM_API_URL) ?? defaults.tikwmApiUrl,
    tiktokStatusMaxDurationSec: Math.max(1, Math.min(58, Number.parseInt(clean(env.MAX_STATUS_DURATION_SEC) ?? String(defaults.tiktokStatusMaxDurationSec), 10) || defaults.tiktokStatusMaxDurationSec)),
    tiktokStatusCooldownMs: Math.max(60_000, Number.parseInt(clean(env.TIKTOK_STATUS_COOLDOWN_MS) ?? String(defaults.tiktokStatusCooldownMs), 10) || defaults.tiktokStatusCooldownMs),
    tiktokStatusCachePath: clean(env.TIKTOK_STATUS_CACHE_PATH) ?? defaults.tiktokStatusCachePath,
    whatsappLogLevel: clean(env.WHATSAPP_LOG_LEVEL) ?? defaults.whatsappLogLevel,
    autoRead: toBoolean(env.AUTO_READ, defaults.autoRead),
    autoOnline: toBoolean(env.AUTO_ONLINE, defaults.autoOnline),
    usePairingCode: toBoolean(env.USE_PAIRING_CODE, defaults.usePairingCode),
    pairingNumber: clean(env.PAIRING_NUMBER) ?? defaults.pairingNumber,
    geminiApiKey: clean(env.GEMINI_API_KEY) ?? null,
    geminiModel: clean(env.GEMINI_MODEL) ?? 'gemini-3.5-flash-lite',
    assistantEnabled: toBoolean(env.ASSISTANT_ENABLED, false),
    assistantGroupEnabled: toBoolean(env.ASSISTANT_GROUP_ENABLED, true),
    assistantPrivateEnabled: toBoolean(env.ASSISTANT_PRIVATE_ENABLED, true),
    assistantExplainErrors: toBoolean(env.ASSISTANT_EXPLAIN_ERRORS, true),
    sbeEnabled: toBoolean(env.SBE_ENABLED, defaults.sbeEnabled),
    sbeAutoRestore: toBoolean(env.SBE_AUTO_RESTORE, defaults.sbeAutoRestore),
    sbeIntervalMs: sbeIntervalHours * 60 * 60 * 1000,
    b2KeyId: clean(env.B2_KEY_ID) ?? null,
    b2ApplicationKey: clean(env.B2_APPLICATION_KEY) ?? null,
    b2Bucket: clean(env.B2_BUCKET) ?? null,
    b2BucketId: clean(env.B2_BUCKET_ID) ?? null,
  });
}
