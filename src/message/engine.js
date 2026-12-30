    }
    if (isPrivateChat) {
      const storedNumber = repositories.users.get(senderJid)?.number ?? null;
      const senderNumber = senderPhoneJid?.endsWith('@s.whatsapp.net')
        ? senderPhoneJid.split('@')[0].replace(\D/g, '')
        : String(storedNumber ?? '').replace(\D/g, '') || null;
      const isOwner = identity.isOwner(senderPhoneJid || senderJid);
      const isAdmin = config.adminNumbers?.some((number) => number === senderNumber) ?? false;