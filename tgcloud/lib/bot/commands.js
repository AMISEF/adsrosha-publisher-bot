// The bot's command menu (the "/" list in Telegram). Admins get /admin in their own list.

const USER_COMMANDS = [
  { command: 'start', description: '🏠 شروع و منوی اصلی' },
  { command: 'menu', description: '📋 نمایش منو' },
  { command: 'help', description: '🧑‍🏫 راهنما' },
  { command: 'id', description: '🆔 آیدی عددی من' },
  { command: 'cancel', description: '✖️ لغو عملیات جاری' },
];

const ADMIN_COMMANDS = [{ command: 'admin', description: '👑 پنل مدیریت' }, ...USER_COMMANDS];

export async function setDefaultCommands(io) {
  await io.call('setMyCommands', { commands: USER_COMMANDS });
  await io.tryCall('setMyDescription', {
    description: '📡 پنل نمایش‌دهنده تبلیغات\n\n💳 کیف پول USDT، انتقال، واریز و برداشت\n👥 زیرمجموعه‌گیری با پورسانت\n\nبرای شروع /start را بزنید.',
  });
  await io.tryCall('setMyShortDescription', { short_description: '📡 پنل نمایش‌دهنده تبلیغات · کیف پول USDT' });
}

export async function setAdminCommands(io, tgId) {
  return io.tryCall('setMyCommands', { commands: ADMIN_COMMANDS, scope: { type: 'chat', chat_id: tgId } });
}

export async function clearAdminCommands(io, tgId) {
  return io.tryCall('deleteMyCommands', { scope: { type: 'chat', chat_id: tgId } });
}
