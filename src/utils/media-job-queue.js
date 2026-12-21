import { createFairMessageQueue } from './message-queue.js';

const MAX_MEDIA_JOBS = 32;
const MAX_MEDIA_JOBS_PER_CHAT = 8;

const mediaQueue = createFairMessageQueue({
  concurrency: 2,
  maxPending: MAX_MEDIA_JOBS,
  maxPendingPerChat: MAX_MEDIA_JOBS_PER_CHAT,
  run: async (job) => {
    const { ctx, task } = job;
    try {
      await task();
      await ctx.react('✅').catch(() => {});
    } catch (error) {
      console.error('[SkyVerse media queue] Job failed:', {
        command: ctx.command?.name ?? 'media',
        chatId: ctx.chatId,
        messageId: ctx.message?.key?.id ?? null,
        error: error?.message ?? String(error),
      });
      await ctx.react('❌').catch(() => {});
      try {
        await ctx.reply('⚠️ Media gagal diproses: ' + String(error?.message ?? error).slice(0, 350));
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
    void ctx.react('❌').catch(() => {});
    void ctx.reply('⚠️ Antrean media sedang penuh. Permintaan belum diterima; coba lagi sebentar.').catch(() => {});
    return false;
  }

  void ctx.react('⏳').catch(() => {});
  return true;
}

export function getMediaJobQueueStats() {
  return mediaQueue.getStats();
}
