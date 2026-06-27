const { Markup }   = require('telegraf');
const db           = require('./database');
const logger       = require('./logger');
const { config }   = require('./config');
const channel      = require('./channel');
const { verifyChannelPermissions } = require('./channel');

function isAdmin(ctx) {
  return String(ctx.from?.id) === String(config.bot.adminChatId);
}

// ─── SESSION STORES ───────────────────────────────────────────────────────────
const broadcastSessions = {};   // userId → { step, type, content, target, pin }
const actionSessions    = {};   // userId → { action }

// ─── TODAY HELPER ─────────────────────────────────────────────────────────────
function todayUTC() { return new Date().toISOString().split('T')[0]; }

// ─── ADMIN PANEL (inline) ────────────────────────────────────────────────────

async function showAdminPanel(ctx, edit = false) {
  const users   = db.users;
  const trades  = db.trades;
  const signals = db.signals;
  const today   = trades.todayStats();
  const chCfg   = db.channel.get();

  const msg =
    `🔐 <b>ADMIN PANEL</b>\n\n` +
    `👥 Total Users: <b>${users.count()}</b>\n` +
    `   💎 Premium: ${users.countPremium()}  |  🆓 Free: ${users.countFree()}\n` +
    `   📈 Spot: ${users.countSpot()}  |  📊 Futures: ${users.countFutures()}\n` +
    `   🤖 Auto Trading: ${users.countActive()}\n` +
    `   👁 Active Today: ${users.countActiveToday()}\n\n` +
    `📈 <b>Trades</b>\n` +
    `   🔓 Open: ${trades.countOpen()}\n` +
    `   📅 Today: ${today.total} (✅${today.wins} ❌${today.losses})\n` +
    `   💰 Today PNL: ${today.pnl >= 0 ? '+' : ''}${today.pnl.toFixed(4)} USDT\n` +
    `   💹 Total PNL: ${parseFloat(trades.totalProfit()) >= 0 ? '+' : ''}${trades.totalProfit()} USDT\n\n` +
    `📡 Signals Today: <b>${signals.todayCount()}</b>\n` +
    `📢 Channel: <b>${chCfg.enabled && chCfg.channel_id ? '🟢 ON' : '🔴 OFF'}</b>\n\n` +
    `⏰ ${new Date().toUTCString()}`;

  const kb = Markup.inlineKeyboard([
    [
      Markup.button.callback('👥 Users',      'adm_users'),
      Markup.button.callback('📈 Trades',     'adm_trades'),
    ],
    [
      Markup.button.callback('📊 Statistics', 'adm_stats'),
      Markup.button.callback('💰 Revenue',    'adm_revenue'),
    ],
    [
      Markup.button.callback('📢 Broadcast',  'adm_broadcast_menu'),
      Markup.button.callback('📡 Channel',    'adm_channel_menu'),
    ],
    [
      Markup.button.callback('⚙️ Settings',   'adm_settings'),
      Markup.button.callback('📋 Logs',       'adm_logs'),
    ],
    [
      Markup.button.callback('🔒 Ban User',   'adm_ban'),
      Markup.button.callback('✅ Unban',      'adm_unban'),
    ],
    [
      Markup.button.callback('🗑 Delete User','adm_delete'),
      Markup.button.callback('💳 Grant Sub',  'adm_grant'),
    ],
    [
      Markup.button.callback('📥 Export',     'adm_export'),
      Markup.button.callback('🔄 Restart',    'adm_restart'),
    ],
  ]);

  try {
    if (edit && ctx.callbackQuery) {
      await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
    } else {
      await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
    }
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── USERS ────────────────────────────────────────────────────────────────────

async function handleAdminUsers(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const all   = db.users.getAll().slice(0, 30);
  const total = db.users.count();

  let msg = `👥 <b>Users (${total} total)</b>\n\n`;
  for (const u of all) {
    const sub = u.subscription === 'active' ? '💎' : '🆓';
    const bot = u.auto_trading ? '🤖' : '—';
    const ban = u.banned ? ' 🚫' : '';
    const mkt = u.market_type ? `[${u.market_type[0].toUpperCase()}]` : '';
    const rec = u.recovery_mode ? ' 🔄' : '';
    msg +=
      `${sub}${bot}${ban}${rec} ${mkt} <b>${u.first_name || u.username || 'N/A'}</b>\n` +
      `  ID: <code>${u.telegram_id}</code>  Bal: ${(u.balance || 0).toFixed(2)} USDT  Trades: ${u.total_trades || 0}  WR: ${u.win_rate || 0}%\n\n`;
  }
  if (total > 30) msg += `<i>...and ${total - 30} more</i>`;

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── TRADES ──────────────────────────────────────────────────────────────────

async function handleAdminTrades(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const trades = db.trades.getAll()
    .sort((a, b) => new Date(b.open_time) - new Date(a.open_time))
    .slice(0, 20);

  let msg = `📈 <b>Recent Trades (${db.trades.count()} total, ${db.trades.countOpen()} open)</b>\n\n`;
  for (const t of trades) {
    const e   = t.status === 'open' ? '🟡' : (t.profit >= 0 ? '✅' : '❌');
    const m   = t.market_type === 'futures' ? '[F]' : '[S]';
    const pct = t.profit_pct ? ` (${t.profit_pct >= 0 ? '+' : ''}${t.profit_pct}%)` : '';
    msg +=
      `${e} ${m} <b>${t.symbol}</b> ${t.side}  Score: ${t.score || '?'}\n` +
      `  UID: <code>${t.user_id}</code>  PNL: <code>${(t.profit || 0).toFixed(4)}</code>${pct}  ${t.status}\n\n`;
  }

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── STATISTICS ───────────────────────────────────────────────────────────────

async function handleAdminStats(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const users  = db.users.getAll();
  const trades = db.trades.getAll();
  const closed = trades.filter((t) => t.status === 'closed');
  const wins   = closed.filter((t) => t.profit > 0);
  const losses = closed.filter((t) => t.profit < 0);
  const wr     = closed.length ? ((wins.length / closed.length) * 100).toFixed(1) : '0';
  const profit = wins.reduce((s, t) => s + t.profit, 0).toFixed(4);
  const loss   = losses.reduce((s, t) => s + Math.abs(t.profit), 0).toFixed(4);
  const net    = (parseFloat(profit) - parseFloat(loss)).toFixed(4);

  const today = db.trades.todayStats();
  const todayStart = new Date(); todayStart.setHours(0,0,0,0);
  const weekStart  = new Date(); weekStart.setDate(weekStart.getDate() - 7);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);

  const filter = (from) => closed.filter((t) => t.close_time && new Date(t.close_time) >= from);
  const weekClosed  = filter(weekStart);
  const monthClosed = filter(monthStart);

  function periodStats(list) {
    const w = list.filter((t) => t.profit > 0);
    const l = list.filter((t) => t.profit < 0);
    const wr = list.length ? ((w.length / list.length) * 100).toFixed(1) : '0';
    const pnl = list.reduce((s, t) => s + (t.profit || 0), 0);
    return `${list.length} trades  ✅${w.length} ❌${l.length}  WR: ${wr}%  PNL: ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} USDT`;
  }

  const recoveryUsers = users.filter((u) => u.recovery_mode).length;
  const pausedUsers   = users.filter((u) => u.trading_paused).length;

  const msg =
    `📊 <b>Bot Statistics</b>\n\n` +
    `👥 <b>Users</b>\n` +
    `  Total: ${users.length}  Premium: ${db.users.countPremium()}  Free: ${db.users.countFree()}\n` +
    `  Spot: ${db.users.countSpot()}  Futures: ${db.users.countFutures()}\n` +
    `  Auto Trading: ${db.users.countActive()}  Banned: ${db.users.countBanned()}\n` +
    `  Recovery Mode: ${recoveryUsers}  Paused Today: ${pausedUsers}\n\n` +
    `📅 <b>Today</b>\n  ${periodStats([...closed].filter((t) => t.close_time?.startsWith(todayUTC())))}\n\n` +
    `📆 <b>This Week</b>\n  ${periodStats(weekClosed)}\n\n` +
    `🗓 <b>This Month</b>\n  ${periodStats(monthClosed)}\n\n` +
    `🏆 <b>All Time</b>\n` +
    `  Trades: ${trades.length}  Open: ${db.trades.countOpen()}  Closed: ${closed.length}\n` +
    `  Win Rate: ${wr}%  (${wins.length}W / ${losses.length}L)\n` +
    `  Profit: +${profit} USDT  Loss: -${loss} USDT\n` +
    `  Net: ${parseFloat(net) >= 0 ? '+' : ''}${net} USDT\n\n` +
    `📡 Signals Generated: ${db.signals.count()}`;

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── REVENUE ─────────────────────────────────────────────────────────────────

async function handleAdminRevenue(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const users   = db.users.getAll();
  const plans   = { daily: 2.99, weekly: 9.99, monthly: 29.99, lifetime: 99.99 };
  const cnts    = { daily: 0, weekly: 0, monthly: 0, lifetime: 0 };
  for (const u of users) { if (u.plan && cnts[u.plan] !== undefined) cnts[u.plan]++; }
  const total   = Object.entries(cnts).reduce((s, [p, c]) => s + (plans[p] || 0) * c, 0).toFixed(2);
  const active  = users.filter((u) => u.subscription === 'active').length;
  const expired = users.filter((u) => u.subscription !== 'active' && u.plan).length;

  const msg =
    `💰 <b>Revenue Overview</b>\n\n` +
    `✅ Active Subscribers: <b>${active}</b>\n` +
    `❌ Expired: <b>${expired}</b>\n\n` +
    `📅 Daily ($2.99):    <b>${cnts.daily}</b>   → $${(cnts.daily * 2.99).toFixed(2)}\n` +
    `📆 Weekly ($9.99):   <b>${cnts.weekly}</b>  → $${(cnts.weekly * 9.99).toFixed(2)}\n` +
    `🗓 Monthly ($29.99): <b>${cnts.monthly}</b> → $${(cnts.monthly * 29.99).toFixed(2)}\n` +
    `♾️ Lifetime ($99.99):<b>${cnts.lifetime}</b>→ $${(cnts.lifetime * 99.99).toFixed(2)}\n\n` +
    `💵 <b>Estimated Total Revenue: $${total}</b>`;

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── SETTINGS ─────────────────────────────────────────────────────────────────

async function handleAdminSettings(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const s = db.settings.get();
  const msg =
    `⚙️ <b>Bot Settings</b>\n\n` +
    `📊 Risk Per Trade: <b>${s.risk_percent}%</b>\n` +
    `⏱ Scan Interval: <b>${s.scan_interval}s</b>\n` +
    `📈 Max Trades: <b>${s.max_trades}</b>\n` +
    `🔧 Maintenance: <b>${s.maintenance ? 'ON' : 'OFF'}</b>\n\n` +
    `To change: send commands like:\n` +
    `<code>set risk 1</code>\n` +
    `<code>set interval 60</code>\n` +
    `<code>set max_trades 5</code>\n` +
    `<code>set maintenance on/off</code>`;

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

async function handleSettingCommand(ctx) {
  const text = ctx.message?.text?.trim() || '';
  const m    = text.match(/^set\s+(\w+)\s+(.+)$/i);
  if (!m) return false;

  const [, key, val] = m;
  const keyMap = {
    risk:        'risk_percent',
    interval:    'scan_interval',
    max_trades:  'max_trades',
    maintenance: 'maintenance',
    welcome:     'welcome_message',
  };
  const dbKey = keyMap[key.toLowerCase()];
  if (!dbKey) return false;

  let parsed = val.trim();
  if (dbKey === 'maintenance') parsed = (parsed.toLowerCase() === 'on');
  else if (dbKey !== 'welcome_message') { parsed = parseFloat(parsed); if (isNaN(parsed)) return false; }

  await db.settings.update({ [dbKey]: parsed });
  await ctx.reply(`✅ <b>${dbKey}</b> updated to <code>${parsed}</code>`, { parse_mode: 'HTML' });
  return true;
}

// ─── LOGS ─────────────────────────────────────────────────────────────────────

async function handleAdminLogs(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const logger = require('./logger');
  const lines  = logger.recentLines(50).join('\n').slice(-4000) || 'No logs yet.';
  const msg    = `📋 <b>Recent Logs (last 50)</b>\n\n<pre>${lines}</pre>`;
  const kb     = Markup.inlineKeyboard([[Markup.button.callback('🔙 Back', 'adm_panel')]]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

// ─── BROADCAST MENU ───────────────────────────────────────────────────────────

async function showBroadcastMenu(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const msg = `📢 <b>Broadcast System</b>\n\nSend a message to all or selected users.\n\nSelect content type:`;
  const kb  = Markup.inlineKeyboard([
    [Markup.button.callback('✉️ Text',       'bc_type_text'),
     Markup.button.callback('🖼 Photo',      'bc_type_photo')],
    [Markup.button.callback('🎬 Video',      'bc_type_video'),
     Markup.button.callback('🎞 GIF',        'bc_type_animation')],
    [Markup.button.callback('🎤 Voice',      'bc_type_voice'),
     Markup.button.callback('📄 Document',   'bc_type_document')],
    [Markup.button.callback('🎵 Audio',      'bc_type_audio'),
     Markup.button.callback('📹 VideoNote',  'bc_type_videonote')],
    [Markup.button.callback('🔙 Back',       'adm_panel')],
  ]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

async function startBroadcast(ctx, type) {
  await ctx.answerCbQuery().catch(() => {});
  const uid  = ctx.from.id;
  broadcastSessions[uid] = { step: 'content', type };

  const typeLabel = {
    text: 'text message', photo: 'photo', video: 'video', animation: 'GIF/animation',
    voice: 'voice message', document: 'document', audio: 'audio', videonote: 'video note',
  };

  await ctx.reply(
    `📢 Send your <b>${typeLabel[type] || type}</b> now:\n\n` +
    `<i>Or type /cancel to abort.</i>`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'bc_cancel')]]),
    }
  );
}

async function handleBroadcastContent(ctx, bot) {
  const uid     = ctx.from.id;
  const session = broadcastSessions[uid];
  if (!session || session.step !== 'content') return;

  const msg = ctx.message;
  let content = {};

  if (session.type === 'text') {
    content.text = msg.text;
  } else if (session.type === 'photo') {
    const ph = msg.photo?.at(-1);
    if (!ph) return ctx.reply('Please send a photo.');
    content = { file_id: ph.file_id, caption: msg.caption || '' };
  } else if (session.type === 'video') {
    if (!msg.video) return ctx.reply('Please send a video.');
    content = { file_id: msg.video.file_id, caption: msg.caption || '' };
  } else if (session.type === 'animation') {
    if (!msg.animation) return ctx.reply('Please send a GIF/animation.');
    content = { file_id: msg.animation.file_id, caption: msg.caption || '' };
  } else if (session.type === 'voice') {
    if (!msg.voice) return ctx.reply('Please send a voice message.');
    content = { file_id: msg.voice.file_id };
  } else if (session.type === 'document') {
    if (!msg.document) return ctx.reply('Please send a document.');
    content = { file_id: msg.document.file_id, caption: msg.caption || '' };
  } else if (session.type === 'audio') {
    if (!msg.audio) return ctx.reply('Please send an audio file.');
    content = { file_id: msg.audio.file_id, caption: msg.caption || '' };
  } else if (session.type === 'videonote') {
    if (!msg.video_note) return ctx.reply('Please send a video note.');
    content = { file_id: msg.video_note.file_id };
  }

  broadcastSessions[uid] = { ...session, step: 'target', content };

  await ctx.reply(
    `📢 <b>Select Target Audience:</b>`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.callback('👥 All Users',     'bc_target_all')],
        [Markup.button.callback('💎 Premium Users', 'bc_target_premium')],
        [Markup.button.callback('🆓 Free Users',    'bc_target_free')],
        [Markup.button.callback('❌ Cancel',         'bc_cancel')],
      ]),
    }
  );
}

async function selectBroadcastTarget(ctx, target) {
  await ctx.answerCbQuery().catch(() => {});
  const uid     = ctx.from.id;
  const session = broadcastSessions[uid];
  if (!session) return;
  broadcastSessions[uid] = { ...session, step: 'pin', target };

  await ctx.editMessageText(
    `📌 <b>Pin Broadcast?</b>\n\nPin the message for each user?`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.callback('📌 Yes — Pin It', 'bc_pin_yes'),
         Markup.button.callback('▶️ No — Just Send', 'bc_pin_no')],
        [Markup.button.callback('❌ Cancel', 'bc_cancel')],
      ]),
    }
  );
}

async function executeBroadcast(ctx, pin, bot) {
  await ctx.answerCbQuery().catch(() => {});
  const uid     = ctx.from.id;
  const session = broadcastSessions[uid];
  delete broadcastSessions[uid];
  if (!session) return;

  const { type, content, target } = session;

  let users = db.users.getAll().filter((u) => !u.banned);
  if (target === 'premium') users = users.filter((u) => u.subscription === 'active');
  if (target === 'free')    users = users.filter((u) => u.subscription !== 'active');

  let sent = 0, failed = 0;

  const statusMsg = await ctx.reply(
    `📢 <b>Broadcasting...</b>\n\nTarget: ${users.length} users`,
    { parse_mode: 'HTML' }
  );

  for (const u of users) {
    try {
      let msg = null;
      const opts = { parse_mode: 'HTML' };

      if (type === 'text') {
        msg = await bot.telegram.sendMessage(u.telegram_id, content.text, opts);
      } else if (type === 'photo') {
        msg = await bot.telegram.sendPhoto(u.telegram_id, content.file_id, { caption: content.caption, ...opts });
      } else if (type === 'video') {
        msg = await bot.telegram.sendVideo(u.telegram_id, content.file_id, { caption: content.caption, ...opts });
      } else if (type === 'animation') {
        msg = await bot.telegram.sendAnimation(u.telegram_id, content.file_id, { caption: content.caption, ...opts });
      } else if (type === 'voice') {
        msg = await bot.telegram.sendVoice(u.telegram_id, content.file_id, opts);
      } else if (type === 'document') {
        msg = await bot.telegram.sendDocument(u.telegram_id, content.file_id, { caption: content.caption, ...opts });
      } else if (type === 'audio') {
        msg = await bot.telegram.sendAudio(u.telegram_id, content.file_id, { caption: content.caption, ...opts });
      } else if (type === 'videonote') {
        msg = await bot.telegram.sendVideoNote(u.telegram_id, content.file_id, opts);
      }

      if (msg && pin) {
        try { await bot.telegram.pinChatMessage(u.telegram_id, msg.message_id); } catch {}
      }
      sent++;
    } catch { failed++; }

    await new Promise((r) => setTimeout(r, 50)); // rate limiting
  }

  try {
    await bot.telegram.editMessageText(
      ctx.from.id, statusMsg.message_id, null,
      `📢 <b>Broadcast Complete</b>\n\n` +
      `✅ Sent: ${sent}\n` +
      `❌ Failed: ${failed}\n` +
      `👥 Total: ${users.length}\n` +
      `📌 Pinned: ${pin ? 'Yes' : 'No'}`,
      { parse_mode: 'HTML' }
    );
  } catch {
    await ctx.reply(`📢 Broadcast done. Sent: ${sent}  Failed: ${failed}`, { parse_mode: 'HTML' });
  }
}

// ─── CHANNEL SETTINGS ────────────────────────────────────────────────────────

async function showChannelMenu(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const cfg = db.channel.get();
  const msg =
    `📡 <b>Channel Settings</b>\n\n` +
    `Channel: <b>${cfg.channel_id || 'Not set'}</b>\n` +
    `Signals: <b>${cfg.enabled ? '🟢 Enabled' : '🔴 Disabled'}</b>\n\n` +
    `To set the channel, send: <code>set channel @yourchannel</code>\n` +
    `or use the channel numeric ID.`;

  const kb = Markup.inlineKeyboard([
    [
      Markup.button.callback('✅ Enable Signals',  'ch_enable'),
      Markup.button.callback('❌ Disable Signals', 'ch_disable'),
    ],
    [Markup.button.callback('🔬 Test Channel',  'ch_test')],
    [Markup.button.callback('🔙 Back',          'adm_panel')],
  ]);
  try {
    await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb });
  } catch {
    await ctx.reply(msg, { parse_mode: 'HTML', ...kb });
  }
}

async function handleChannelEnable(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const cfg = db.channel.get();
  if (!cfg.channel_id) {
    return ctx.answerCbQuery('Set a channel first: send  set channel @id', { show_alert: true });
  }
  await db.channel.update({ enabled: true });
  await ctx.reply('✅ Channel signals enabled.', { parse_mode: 'HTML' });
  await showChannelMenu(ctx);
}

async function handleChannelDisable(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await db.channel.update({ enabled: false });
  await ctx.reply('🔴 Channel signals disabled.', { parse_mode: 'HTML' });
  await showChannelMenu(ctx);
}

async function handleChannelTest(ctx) {
  await ctx.answerCbQuery('Testing channel...').catch(() => {});
  const cfg = db.channel.get();
  if (!cfg.channel_id) {
    return ctx.reply('⚠️ No channel configured. Send: <code>set channel @yourchannel</code>', { parse_mode: 'HTML' });
  }

  const result = await verifyChannelPermissions(cfg.channel_id);
  if (result.ok) {
    await ctx.reply(
      `✅ <b>Channel OK</b>\n\nName: ${result.chatTitle}\nBot status: ${result.status}\nCan post: Yes`,
      { parse_mode: 'HTML' }
    );
    // Send a test message
    try {
      const { botRef } = require('./channel');
      // Just test posting
      await ctx.reply(`🟢 Test passed. Bot can post to: <b>${result.chatTitle}</b>`, { parse_mode: 'HTML' });
    } catch {}
  } else {
    await ctx.reply(`❌ <b>Channel Test Failed</b>\n\nError: ${result.error}`, { parse_mode: 'HTML' });
  }
}

// ─── USER ACTIONS ─────────────────────────────────────────────────────────────

async function promptAction(ctx, action) {
  await ctx.answerCbQuery().catch(() => {});
  actionSessions[ctx.from.id] = { action };
  const labels = {
    ban: 'ban',  unban: 'unban', delete: 'delete', grant: 'grant subscription to',
  };
  await ctx.reply(
    `Enter the Telegram ID or @username to <b>${labels[action] || action}</b>:`,
    {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([[Markup.button.callback('❌ Cancel', 'adm_panel')]]),
    }
  );
}

async function handleActionInput(ctx, bot) {
  const uid     = ctx.from.id;
  const session = actionSessions[uid];
  if (!session) return;

  const text   = ctx.message?.text?.trim() || '';
  const action = session.action;

  // Grant plan: expects "123456789 monthly"
  if (action === 'grant') {
    const parts  = text.split(/\s+/);
    const target = parts[0];
    const plan   = (parts[1] || 'monthly').toLowerCase();
    const plans  = { daily: 1, weekly: 7, monthly: 30, lifetime: null };

    let user = db.users.findById(target) || db.users.findByUsername(target.replace('@', ''));
    if (!user) { delete actionSessions[uid]; return ctx.reply('❌ User not found.'); }

    const days    = plans[plan];
    const expiry  = days !== null ? new Date(Date.now() + days * 86400000).toISOString() : null;
    await db.users.update(user.telegram_id, {
      subscription: 'active', plan,
      subscription_expiry: expiry,
    });
    delete actionSessions[uid];
    await ctx.reply(`✅ Granted <b>${plan}</b> plan to <code>${user.telegram_id}</code>`, { parse_mode: 'HTML' });

    try {
      const planLabels = { daily: '1 day', weekly: '7 days', monthly: '30 days', lifetime: 'Lifetime' };
      await bot.telegram.sendMessage(
        user.telegram_id,
        `🎉 <b>Subscription Activated!</b>\n\nPlan: <b>${plan.toUpperCase()}</b> (${planLabels[plan] || plan})\nAuto trading is now available.\n\nWelcome to the bot!`,
        { parse_mode: 'HTML' }
      );
    } catch {}
    return;
  }

  // Ban / Unban / Delete
  let user = db.users.findById(text) || db.users.findByUsername(text.replace('@', ''));
  if (!user) { delete actionSessions[uid]; return ctx.reply('❌ User not found.'); }

  if (action === 'ban') {
    await db.users.update(user.telegram_id, { banned: true, auto_trading: false });
    await ctx.reply(`🚫 User <code>${user.telegram_id}</code> banned.`, { parse_mode: 'HTML' });
  } else if (action === 'unban') {
    await db.users.update(user.telegram_id, { banned: false });
    await ctx.reply(`✅ User <code>${user.telegram_id}</code> unbanned.`, { parse_mode: 'HTML' });
  } else if (action === 'delete') {
    await db.users.delete(user.telegram_id);
    await ctx.reply(`🗑 User <code>${user.telegram_id}</code> deleted.`, { parse_mode: 'HTML' });
  }

  delete actionSessions[uid];
}

// ─── EXPORT ──────────────────────────────────────────────────────────────────

async function handleExport(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  try {
    const data = {
      users:    db.users.getAll(),
      trades:   db.trades.getAll(),
      signals:  db.signals.getAll(),
      settings: db.settings.get(),
      exported: new Date().toISOString(),
    };
    const json = JSON.stringify(data, null, 2);
    const buf  = Buffer.from(json, 'utf8');
    await ctx.replyWithDocument(
      { source: buf, filename: `bot_export_${Date.now()}.json` },
      { caption: '📥 Full database export' }
    );
  } catch (err) {
    await ctx.reply('❌ Export failed: ' + err.message);
  }
}

// ─── RESTART ─────────────────────────────────────────────────────────────────

async function handleRestart(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  await ctx.reply('🔄 Restarting bot process...', { parse_mode: 'HTML' });
  logger.info('Admin requested restart');
  setTimeout(() => process.exit(0), 1000);
}

// ─── CHANNEL COMMAND HANDLER ─────────────────────────────────────────────────

async function handleChannelCommand(ctx) {
  const text = ctx.message?.text?.trim() || '';
  const m    = text.match(/^set\s+channel\s+(.+)$/i);
  if (!m) return false;
  const channelId = m[1].trim();
  await db.channel.update({ channel_id: channelId });
  await ctx.reply(
    `📡 Channel set to: <code>${channelId}</code>\n\nUse "Test Channel" to verify bot permissions.`,
    { parse_mode: 'HTML' }
  );
  return true;
}

function todayUTC() { return new Date().toISOString().split('T')[0]; }

module.exports = {
  isAdmin,
  showAdminPanel,
  handleAdminUsers,
  handleAdminTrades,
  handleAdminStats,
  handleAdminRevenue,
  handleAdminSettings,
  handleAdminLogs,
  handleSettingCommand,
  handleChannelCommand,
  showBroadcastMenu,
  startBroadcast,
  handleBroadcastContent,
  selectBroadcastTarget,
  executeBroadcast,
  showChannelMenu,
  handleChannelEnable,
  handleChannelDisable,
  handleChannelTest,
  promptAction,
  handleActionInput,
  handleExport,
  handleRestart,
  broadcastSessions,
  actionSessions,
};
