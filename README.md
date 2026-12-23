# SkyVerse

A modern, modular, and extensible WhatsApp bot built with Node.js and Baileys.

## Implemented foundations

SkyVerse is a modular WhatsApp bot with the following implemented foundations:

- Node.js 20+ runtime baseline
- ES modules
- Environment-based configuration
- Structured logger and error foundation
- SQLite-backed persistence
- Dynamic command registry
- WhatsApp Multi-Device connection with multi-file auth
- QR login by default
- Optional pairing-code login with QR fallback
- Automatic reconnect with bounded backoff
- Graceful shutdown handling
- Dynamic command registry with access tiers, cooldowns, and aliases
- Group moderation, Anti-Delete, welcome/goodbye, attendance, and warning services
- Media conversion, sticker generation, Sound Sticker, and bounded FFmpeg workers
- Downloader, maker, and background-removal connectors with retries and circuit breakers
- Economy, game sessions, reminders, and the optional Gemini support assistant
- Runtime diagnostics through `.health`

## Development

Copy `.env.example` to `.env`, adjust the values, then run:

```bash
npm start
```

For development with Node watch mode:

```bash
npm run dev
```

### Login methods

QR login is the default and requires no extra configuration.

To opt into pairing-code login, set:

```env
USE_PAIRING_CODE=true
PAIRING_NUMBER=628xxxxxxxxxx
```

The phone number is normalized to digits by SkyVerse. Keep the country code and do not include a plus sign in the value.

If the pairing-code request cannot be generated or the number is invalid, SkyVerse falls back to printing the QR code instead of stopping startup.

### Optional AI support assistant

SkyVerse can use the Gemini API to answer detected questions about bot commands and features, in private chats and groups. It is opt-in and remains disabled by default.

Configure these variables in your hosting panel (for example, Pterodactyl) or local environment:

```env
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash-lite
ASSISTANT_ENABLED=true
ASSISTANT_GROUP_ENABLED=true
ASSISTANT_PRIVATE_ENABLED=true
ASSISTANT_EXPLAIN_ERRORS=true
```

- `GEMINI_API_KEY`: required. Keep it private; never commit it or send it in chat.
- `GEMINI_MODEL`: optional model override.
- `ASSISTANT_ENABLED`: master switch. Must be `true` and a valid API key must be configured.
- `ASSISTANT_GROUP_ENABLED` / `ASSISTANT_PRIVATE_ENABLED`: independently enable responses in groups and private chats.
- `ASSISTANT_EXPLAIN_ERRORS`: allow the assistant to explain command failures. If the AI service is unavailable or rate-limited locally, SkyVerse falls back to the normal command error message.

The assistant uses local intent detection; ordinary conversation is not sent to Gemini. It builds its command reference from the visible command registry. It does not execute commands on a user's behalf.

### Assistant behavior and limits

- Replies are generated only when a help-related message is detected, or when a user mentions/replies to the bot with a help request.
- Command messages beginning with the configured prefix are left to the normal command handler.
- Group moderation runs before assistant handling.
- Responses may be cached briefly and per-user cooldowns limit repeated API calls.
- AI explanations are informational; they do not diagnose or repair runtime problems automatically.
- Do not share passwords, OTPs, private account data, or API keys with the assistant.

## Runtime health diagnostics

Use `.health` in WhatsApp to inspect the current process without exposing credentials or provider URLs. It reports:
- WhatsApp socket identity availability and Node.js runtime
- Message queue depth, active workers, processed messages, and queue drops
- Process memory usage
- FFmpeg active process count and bounded media queue
- SQLite dirty snapshot state, flush activity, and last backup age
- Provider circuit-breaker state and retry cooldowns

The message and circuit counters are process-local and reset when SkyVerse restarts. An `open` circuit means repeated transient errors temporarily paused that provider; a successful half-open probe closes it again.

## Verification

Run the syntax check and smoke test before deploying:

```bash
npm run check
npm run smoke
```

The smoke test covers command loading, provider wiring, media helpers, economy, games, rich messages, and media-target regressions.


## Backup Engine

See [docs/backup-engine.md](docs/backup-engine.md) for Backblaze B2 setup, automatic cloud snapshots, and safe migration to a new VPS.
