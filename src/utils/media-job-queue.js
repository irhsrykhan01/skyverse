import { formatCommandError } from './errors.js';
import { createFairMessageQueue } from './message-queue.js';

const MAX_MEDIA_JOBS = 32;
const MAX_MEDIA_JOBS_PER_CHAT = 8;

const ADAPTIVE_PRESENCE_DELAY_MS = 450;

// Only show composing when a media job is genuinely taking time. Fast jobs
// finish without a typing indicator; presence failures never fail the job.
async function runWithAdaptivePresence(ctx, task) {
  let finished = false;
  let state = 'idle';
  let presencePromise = null;
  const timer = setTimeout(() => {
    if (finished || typeof ctx?.sendPresence !== 'function') return;
    presencePromise = Promise.resolve()
      .then(() => ctx.sendPresence('composing'))
      .then(() => {
        state = 'composing';
        if (finished) {
          state = 'paused';
          return ctx.sendPresence('paused');
        }
      })
      .catch(() => {});
  }, ADAPTIVE_PRESENCE_DELAY_MS);
  timer.unref?.();

  try {
    return await task();
  } finally {
    finished = true;
    clearTimeout(timer);
    if (state === 'composing') {
      state = 'paused';
      void Promise.resolve(ctx.sendPresence('paused')).catch(() => {});
    }
    // If composing is still being sent, its continuation sends paused after it
    // settles. Do not await a presence network round-trip on the media path.
    void presencePromise;
  }
}

async function refundLimit(ctx) {
  const receipt = ctx?.limitReceipt;
  if (!receipt?.ok || typeof ctx?.economy?.refundLimit !== 'function') return false;
  try {
    const refunded = ctx.economy.refundLimit(ctx.senderJid, receipt);
    if (refunded) await ctx.economy.persist();
    return refunded;
  } catch (error) {
    console.error('[SkyVerse media queue] Limit refund failed:', error?.message ?? String(error));
    return false;
  }
}

const mediaQueue = createFairMessageQueue({
  concurrency: 2,
  maxPending: MAX_MEDIA_JOBS,
  maxPendingPerChat: MAX_MEDIA_JOBS_PER_CHAT,
  onTaskStart: (job, chatId, metrics) => {
    if (job?.ctx?.command?.name !== 'saudio') return;
    console.info('[SkyVerse media timing]', JSON.stringify({
      event: 'saudio-media-queue',
      chatId,
      queueWaitMs: metrics.queueWaitMs,
      activeWorkers: metrics.activeWorkers,
      pendingMessages: metrics.pendingMessages,
    }));
  },
  onTaskComplete: (job, chatId, metrics) => {
    if (job?.ctx?.command?.name !== 'saudio') return;
    console.info('[SkyVerse media timing]', JSON.stringify({
      event: 'saudio-media-queue-complete',
      chatId,
      queueWaitMs: metrics.queueWaitMs,
      executionMs: metrics.executionMs,
      ok: metrics.ok,
      failed: metrics.failed,
    }));
  },
  run: async (job) => {
    const { ctx, task } = job;
    try {
      await runWithAdaptivePresence(ctx, task);
      await ctx.apiWatchdog?.resolveRuntimeErrors?.({ command: ctx.command?.name });
      if (ctx.limitReceipt?.ok && typeof ctx.economy?.commitLimit === 'function') {
        const committed = ctx.economy.commitLimit(ctx.senderJid, ctx.limitReceipt);
        if (!committed) throw new Error('Limit reservation could not be committed after media delivery.');
        await ctx.economy.persist();
      }
      await ctx.react('✅').catch(() => {});
    } catch (error) {
      await refundLimit(ctx);
      if (error?.code !== 'USER_INPUT') {
        await ctx.apiWatchdog?.recordRuntimeError?.({
          source: 'media-job',
          command: ctx.command?.name ?? 'media',
          code: error?.code ?? error?.name ?? 'MEDIA_JOB_ERROR',
          summary: error?.message ?? String(error),
        });
      }
      console.error('[SkyVerse media queue] Job failed:', {
        command: ctx.command?.name ?? 'media',
        chatId: ctx.chatId,
        messageId: ctx.message?.key?.id ?? null,
        error: error?.message ?? String(error),
      });
      await ctx.react('❌').catch(() => {});
      try {
        const reason = formatCommandError(error);
        const failureMessage = ctx.command?.name === 'saudio'
          ? '❌ Sound Sticker gagal dibuat.\nPenyebab: ' + reason
          : '⚠️ Media gagal diproses.\nPenyebab: ' + reason;
        await ctx.reply(failureMessage);
      } catch (replyError) {
        console.error('[SkyVerse media queue] Failed to deliver error reply:', replyError);
      }
      throw error;
    }
  },
});

export function enqueueMediaJob(ctx, task) {
  if (!ctx || typeof ctx.chatId !== 'string' || typeof task !== 'function') {
    throw new TypeError('Media job requires a valid message context and task.');
  }

  const result = mediaQueue.enqueue(ctx.chatId, { ctx, task });
  if (!result.accepted) {
    void refundLimit(ctx);
    if (result.reason === 'queue_stopped') return false;
    void ctx.react('❌').catch(() => {});
    void ctx.reply('⚠️ Antrean media sedang penuh. Permintaan belum diterima; coba lagi sebentar.').catch(() => {});
    return false;
  }

  void ctx.react('⏳').catch(() => {});
  return true;
}

export function stopMediaJobQueue() {
  return mediaQueue.stop();
}

export function getMediaJobQueueStats() {
  return mediaQueue.getStats();
}
