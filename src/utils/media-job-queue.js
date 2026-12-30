import { formatCommandError } from './errors.js';
import { createFairMessageQueue } from './message-queue.js';
import { withTyping } from './typing-presence.js';

const MAX_MEDIA_JOBS = 32;
const MAX_MEDIA_JOBS_PER_CHAT = 8;

// Media jobs share the global per-chat typing lifecycle with every other reply path.
async function runWithAdaptivePresence(ctx, task) {
  const presenceSocket = ctx?.socket ?? (typeof ctx?.sendPresence === 'function'
    ? { sendPresenceUpdate: (type) => ctx.sendPresence(type) }
    : null);
  return withTyping(presenceSocket, ctx?.chatId, task, {
    startDelayMs: 450,
    isSocketActive: (socket) => !ctx?.isSocketActive || socket === ctx.socket && ctx.isSocketActive(socket),
  });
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
