export async function assertBotAdminForModeration(ctx) {
  const capability = await ctx.capabilities.group(ctx.chatId);
  if (!capability.known || !capability.isAdmin) {
    throw new Error('Bot harus menjadi admin group sebelum proteksi otomatis dapat diaktifkan.');
  }
}
