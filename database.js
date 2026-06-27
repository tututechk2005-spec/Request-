const fs   = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { config, SIGNAL_COOLDOWN_MS } = require('./config');
const logger = require('./logger');

// ─── ENSURE DATA DIR ─────────────────────────────────────────────────────────
const DATA_DIR = './data';
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync('./logs'))  fs.mkdirSync('./logs',  { recursive: true });

// ─── LOCK SYSTEM ─────────────────────────────────────────────────────────────
const _locks = {};
function withLock(file, fn) {
  if (!_locks[file]) _locks[file] = Promise.resolve();
  const result = _locks[file].then(() => fn());
  _locks[file]  = result.catch(() => {});
  return result;
}

// ─── JSON I/O ─────────────────────────────────────────────────────────────────
function readJSON(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch { return null; }
}
function writeJSON(filePath, data) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (err) {
    logger.error('writeJSON failed', { file: filePath, err: err.message });
    return false;
  }
}

function todayUTC() { return new Date().toISOString().split('T')[0]; }

const db = {

  // ── SETTINGS ─────────────────────────────────────────────────────────────
  settings: {
    get() {
      return readJSON(config.paths.settings) || {
        risk_percent:    1,
        scan_interval:   60,
        max_trades:      5,
        maintenance:     false,
        welcome_message: '',
        channel_id:      '',
        channel_enabled: false,
      };
    },
    async update(patch) {
      return withLock(config.paths.settings, () => {
        const updated = { ...db.settings.get(), ...patch };
        writeJSON(config.paths.settings, updated);
        return updated;
      });
    },
  },

  // ── CHANNEL CONFIG ────────────────────────────────────────────────────────
  channel: {
    get() {
      return readJSON(config.paths.channel) || { channel_id: '', enabled: false, messages: {} };
    },
    async update(patch) {
      return withLock(config.paths.channel, () => {
        const updated = { ...db.channel.get(), ...patch };
        writeJSON(config.paths.channel, updated);
        return updated;
      });
    },
    async saveMessageId(signalId, messageId) {
      return withLock(config.paths.channel, () => {
        const cur = db.channel.get();
        cur.messages = cur.messages || {};
        cur.messages[signalId] = { message_id: messageId };
        const keys = Object.keys(cur.messages);
        if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete cur.messages[k];
        writeJSON(config.paths.channel, cur);
        return true;
      });
    },
    getMessageId(signalId) {
      return db.channel.get().messages?.[signalId]?.message_id || null;
    },
  },

  // ── USERS ─────────────────────────────────────────────────────────────────
  users: {
    getAll()      { return readJSON(config.paths.users) || []; },
    findById(id)  { return db.users.getAll().find((u) => String(u.telegram_id) === String(id)) || null; },
    findByUsername(u) { return db.users.getAll().find((x) => x.username === u) || null; },

    async create(data) {
      return withLock(config.paths.users, () => {
        const users = db.users.getAll();
        const exists = users.find((u) => String(u.telegram_id) === String(data.telegram_id));
        if (exists) return exists;
        const user = {
          telegram_id:          String(data.telegram_id),
          username:             data.username    || '',
          first_name:           data.first_name  || '',
          join_date:            new Date().toISOString(),
          api_key:              '',
          api_secret:           '',
          market_type:          '',
          testnet:              false,
          balance:              0,
          available_balance:    0,
          margin_balance:       0,
          unrealized_pnl:       0,
          subscription:         'inactive',
          plan:                 null,
          subscription_expiry:  null,
          auto_trading:         false,
          total_trades:         0,
          spot_trades:          0,
          futures_trades:       0,
          wins:                 0,
          losses:               0,
          breakeven:            0,
          consecutive_wins:     0,
          consecutive_losses:   0,
          win_rate:             0,
          total_profit:         0,
          total_loss:           0,
          net_pnl:              0,
          avg_win:              0,
          avg_loss:             0,
          active_trades:        0,
          recovery_mode:        false,
          recovery_triggered:   0,
          daily_wins:           0,
          daily_losses:         0,
          daily_reset_date:     todayUTC(),
          trading_paused:       false,
          banned:               false,
          referral_code:        null,
          referred_by:          null,
          referred_by_code:     null,
          total_referrals:      0,
          referral_earnings:    0,
          last_binance_sync:    null,
          today_pnl:            0,
          weekly_pnl:           0,
          monthly_pnl:          0,
        };
        users.push(user);
        writeJSON(config.paths.users, users);
        return user;
      });
    },

    async update(id, patch) {
      return withLock(config.paths.users, () => {
        const users = db.users.getAll();
        const idx   = users.findIndex((u) => String(u.telegram_id) === String(id));
        if (idx === -1) return null;
        users[idx] = { ...users[idx], ...patch };
        writeJSON(config.paths.users, users);
        return users[idx];
      });
    },

    async delete(id) {
      return withLock(config.paths.users, () => {
        writeJSON(config.paths.users, db.users.getAll().filter((u) => String(u.telegram_id) !== String(id)));
        return true;
      });
    },

    count()           { return db.users.getAll().length; },
    countPremium()    { return db.users.getAll().filter((u) => u.subscription === 'active').length; },
    countFree()       { return db.users.getAll().filter((u) => u.subscription !== 'active').length; },
    countActive()     { return db.users.getAll().filter((u) => u.auto_trading).length; },
    countBanned()     { return db.users.getAll().filter((u) => u.banned).length; },
    countSpot()       { return db.users.getAll().filter((u) => u.market_type === 'spot').length; },
    countFutures()    { return db.users.getAll().filter((u) => u.market_type === 'futures').length; },
    countActiveToday() {
      const today = todayUTC();
      return db.users.getAll().filter((u) => u.daily_reset_date === today && (u.daily_wins > 0 || u.daily_losses > 0)).length;
    },

    async resetDailyIfNeeded(id) {
      const user  = db.users.findById(id);
      if (!user) return;
      const today = todayUTC();
      if (user.daily_reset_date !== today) {
        await db.users.update(id, { daily_wins: 0, daily_losses: 0, daily_reset_date: today, trading_paused: false });
      }
    },
  },

  // ── TRADES ────────────────────────────────────────────────────────────────
  trades: {
    getAll()         { return readJSON(config.paths.trades) || []; },
    findById(id)     { return db.trades.getAll().find((t) => t.trade_id === id) || null; },
    forUser(uid)     { return db.trades.getAll().filter((t) => String(t.user_id) === String(uid)); },
    openForUser(uid) { return db.forUser(uid).filter((t) => t.status === 'open'); },

    findOpenImported(userId, symbol, marketType, side) {
      return db.trades.getAll().find((t) =>
        String(t.user_id) === String(userId) &&
        t.symbol === symbol && t.market_type === marketType &&
        t.side === side && t.status === 'open' && t.imported === true
      ) || null;
    },

    findOpenBySymbolSide(userId, symbol, side) {
      return db.trades.getAll().find((t) =>
        String(t.user_id) === String(userId) &&
        t.symbol === symbol && t.side === side && t.status === 'open'
      ) || null;
    },

    findOpenBySymbol(userId, symbol, marketType) {
      return db.trades.getAll().find((t) =>
        String(t.user_id) === String(userId) &&
        t.symbol === symbol && t.market_type === marketType && t.status === 'open'
      ) || null;
    },

    // Find duplicate open trades (same user+symbol+side, more than one)
    findDuplicates() {
      const all  = db.trades.getAll().filter((t) => t.status === 'open');
      const seen = new Map();
      const dups = [];
      for (const t of all) {
        const key = `${t.user_id}:${t.symbol}:${t.side}`;
        if (seen.has(key)) {
          dups.push(t);
        } else {
          seen.set(key, t);
        }
      }
      return dups;
    },

    countBreakeven(uid) {
      const trades = uid ? db.trades.forUser(uid) : db.trades.getAll();
      return trades.filter((t) => t.status === 'closed' && t.result === 'BREAKEVEN').length;
    },

    async create(data) {
      return withLock(config.paths.trades, () => {
        const trades = db.trades.getAll();
        const trade  = {
          trade_id:          uuidv4(),
          user_id:           String(data.user_id),
          market_type:       data.market_type || 'spot',
          symbol:            data.symbol,
          side:              data.side,
          entry:             data.entry,
          sl:                data.sl    || null,
          tp:                data.tp    || null,
          quantity:          data.quantity || 0,
          leverage:          data.leverage || 1,
          margin_used:       data.margin_used || 0,
          risk_pct:          data.risk_pct || 1,
          score:             data.score || 0,
          signal_id:         data.signal_id || '',
          order_id:          String(data.order_id || ''),
          sl_order_id:       String(data.sl_order_id || ''),
          tp_order_id:       String(data.tp_order_id || ''),
          status:            'open',
          imported:          data.imported || false,
          profit:            0,
          profit_pct:        0,
          result:            null,
          current_price:     data.current_price || data.entry,
          liquidation_price: data.liquidation_price || null,
          open_time:         data.open_time || new Date().toISOString(),
          close_time:        null,
          close_reason:      null,
          close_price:       null,
          notified:          false,
          user_message_ids:  data.user_message_ids || {},
        };
        trades.push(trade);
        writeJSON(config.paths.trades, trades);
        return trade;
      });
    },

    // Upsert imported: UPDATE if open imported trade exists, INSERT if not
    async upsertImported(data) {
      return withLock(config.paths.trades, () => {
        const trades = db.trades.getAll();
        const idx = trades.findIndex((t) =>
          String(t.user_id) === String(data.user_id) &&
          t.symbol === data.symbol && t.market_type === data.market_type &&
          t.side === data.side && t.status === 'open' && t.imported === true
        );
        if (idx !== -1) {
          trades[idx] = {
            ...trades[idx],
            current_price:     data.current_price     ?? trades[idx].current_price,
            profit:            data.profit            ?? trades[idx].profit,
            profit_pct:        data.profit_pct        ?? trades[idx].profit_pct,
            quantity:          data.quantity          ?? trades[idx].quantity,
            leverage:          data.leverage          ?? trades[idx].leverage,
            sl:                data.sl                ?? trades[idx].sl,
            tp:                data.tp                ?? trades[idx].tp,
            liquidation_price: data.liquidation_price ?? trades[idx].liquidation_price,
            margin_used:       data.margin_used       ?? trades[idx].margin_used,
          };
          writeJSON(config.paths.trades, trades);
          return { trade: trades[idx], created: false };
        }
        const trade = {
          trade_id:          uuidv4(),
          user_id:           String(data.user_id),
          market_type:       data.market_type || 'futures',
          symbol:            data.symbol,
          side:              data.side,
          entry:             data.entry,
          sl:                data.sl || null,
          tp:                data.tp || null,
          quantity:          data.quantity || 0,
          leverage:          data.leverage || 1,
          margin_used:       data.margin_used || 0,
          risk_pct:          data.risk_pct || 0,
          score:             0,
          signal_id:         '',
          order_id:          String(data.order_id || ''),
          sl_order_id:       String(data.sl_order_id || ''),
          tp_order_id:       String(data.tp_order_id || ''),
          status:            'open',
          imported:          true,
          profit:            data.profit || 0,
          profit_pct:        data.profit_pct || 0,
          result:            null,
          current_price:     data.current_price || data.entry,
          liquidation_price: data.liquidation_price || null,
          open_time:         data.open_time || new Date().toISOString(),
          close_time:        null,
          close_reason:      null,
          close_price:       null,
          notified:          false,
          user_message_ids:  {},
        };
        trades.push(trade);
        writeJSON(config.paths.trades, trades);
        return { trade, created: true };
      });
    },

    async update(id, patch) {
      return withLock(config.paths.trades, () => {
        const trades = db.trades.getAll();
        const idx    = trades.findIndex((t) => t.trade_id === id);
        if (idx === -1) return null;
        trades[idx] = { ...trades[idx], ...patch };
        writeJSON(config.paths.trades, trades);
        return trades[idx];
      });
    },

    count()       { return db.trades.getAll().length; },
    countOpen()   { return db.trades.getAll().filter((t) => t.status === 'open').length; },

    todayStats() {
      const today  = todayUTC();
      const closed = db.trades.getAll().filter((t) => t.status === 'closed' && t.close_time?.startsWith(today));
      return {
        total:    closed.length,
        wins:     closed.filter((t) => t.result === 'WIN').length,
        losses:   closed.filter((t) => t.result === 'LOSS').length,
        breakeven: closed.filter((t) => t.result === 'BREAKEVEN').length,
        pnl:      closed.reduce((s, t) => s + (t.profit || 0), 0),
      };
    },
    weekStats() {
      const week   = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const closed = db.trades.getAll().filter((t) => t.status === 'closed' && t.close_time >= week);
      return {
        total:    closed.length,
        wins:     closed.filter((t) => t.result === 'WIN').length,
        losses:   closed.filter((t) => t.result === 'LOSS').length,
        breakeven: closed.filter((t) => t.result === 'BREAKEVEN').length,
        pnl:      closed.reduce((s, t) => s + (t.profit || 0), 0),
      };
    },
    monthStats() {
      const month  = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();
      const closed = db.trades.getAll().filter((t) => t.status === 'closed' && t.close_time >= month);
      return {
        total:    closed.length,
        wins:     closed.filter((t) => t.result === 'WIN').length,
        losses:   closed.filter((t) => t.result === 'LOSS').length,
        breakeven: closed.filter((t) => t.result === 'BREAKEVEN').length,
        pnl:      closed.reduce((s, t) => s + (t.profit || 0), 0),
      };
    },
    totalProfit() {
      return db.trades.getAll().reduce((s, t) => s + (t.profit || 0), 0).toFixed(4);
    },
  },

  // ── SIGNALS ───────────────────────────────────────────────────────────────
  signals: {
    getAll()    { return readJSON(config.paths.signals) || []; },
    findById(id){ return db.signals.getAll().find((s) => s.signal_id === id) || null; },
    recent(n = 20) {
      return db.signals.getAll()
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, n);
    },
    todayCount() {
      return db.signals.getAll().filter((s) => s.timestamp?.startsWith(todayUTC())).length;
    },

    // ── DUPLICATE SIGNAL CHECK ─────────────────────────────────────────────
    // Checks: open trade exists, or same signal within cooldown AND within 0.5% entry zone
    findActiveDuplicate(symbol, side, marketType, entryPrice) {
      const sigs    = db.signals.getAll();
      const now     = Date.now();
      const cooldown = SIGNAL_COOLDOWN_MS || (4 * 60 * 60 * 1000);

      // Open trade exists for this symbol+side
      const openTrades = db.trades.getAll().filter((t) =>
        t.symbol === symbol && t.side === side &&
        t.market_type === marketType && t.status === 'open'
      );
      if (openTrades.length > 0) {
        return { duplicate: true, reason: 'OPEN_TRADE_EXISTS' };
      }

      // Recent signal within cooldown — also check entry zone (within 0.5%)
      const recentSame = sigs.find((s) => {
        if (s.symbol !== symbol || s.signal !== side || s.market_type !== marketType) return false;
        const age = now - new Date(s.timestamp).getTime();
        if (age >= cooldown) return false;
        // Entry zone check: if entryPrice provided, must be within 0.5%
        if (entryPrice && s.entry) {
          const diff = Math.abs(entryPrice - s.entry) / s.entry;
          if (diff > 0.005) return false; // Different zone — allow signal
        }
        return true;
      });
      if (recentSame) {
        return { duplicate: true, reason: 'COOLDOWN_ACTIVE', signal: recentSame };
      }

      return { duplicate: false };
    },

    async create(data) {
      return withLock(config.paths.signals, () => {
        const sigs = db.signals.getAll();
        const sig  = {
          signal_id:     uuidv4(),
          market_type:   data.market_type || 'spot',
          symbol:        data.symbol,
          signal:        data.signal,
          entry:         data.entry,
          sl:            data.sl,
          tp:            data.tp,
          rr:            data.rr || '',
          score:         data.score || 0,
          grade:         data.grade || 'STRONG',
          confirmations: data.confirmations || {},
          atr:           data.atr || 0,
          timestamp:     new Date().toISOString(),
        };
        sigs.push(sig);
        if (sigs.length > 2000) sigs.splice(0, sigs.length - 2000);
        writeJSON(config.paths.signals, sigs);
        return sig;
      });
    },

    count() { return db.signals.getAll().length; },
  },

  // ── DATABASE CLEANUP ──────────────────────────────────────────────────────
  // Removes duplicate open trades and orphan signals. Called on startup and periodically.
  async cleanOrphansAndDuplicates() {
    return withLock(config.paths.trades, () => {
      const trades  = db.trades.getAll();
      const seen    = new Map();
      const cleaned = [];
      let dupCount  = 0;

      for (const t of trades) {
        if (t.status !== 'open') { cleaned.push(t); continue; }
        const key = `${t.user_id}:${t.symbol}:${t.side}:${t.market_type}`;
        if (seen.has(key)) {
          // Keep the one with a real order_id (Binance-confirmed), else keep the newer one
          const existing = seen.get(key);
          const existingIdx = cleaned.indexOf(existing);
          if (!existing.order_id && t.order_id) {
            // Replace existing with this one
            cleaned.splice(existingIdx, 1, t);
            seen.set(key, t);
          }
          // else drop current duplicate
          dupCount++;
          logger.warn(`[DB-CLEAN] Removed duplicate trade: ${t.trade_id} (${t.symbol} ${t.side} user:${t.user_id})`);
        } else {
          seen.set(key, t);
          cleaned.push(t);
        }
      }

      if (dupCount > 0) {
        writeJSON(config.paths.trades, cleaned);
        logger.info(`[DB-CLEAN] Removed ${dupCount} duplicate open trade(s)`);
      }

      // Clean duplicate signals (same symbol+side+market within 10 minutes)
      const sigs    = db.signals.getAll();
      const sigSeen = new Map();
      const cleanSigs = [];
      let sigDups = 0;

      for (const s of [...sigs].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))) {
        const key = `${s.symbol}:${s.signal}:${s.market_type}`;
        const existing = sigSeen.get(key);
        if (existing) {
          const ageDiff = Math.abs(new Date(existing.timestamp) - new Date(s.timestamp));
          if (ageDiff < 10 * 60 * 1000) { sigDups++; continue; } // within 10min = dup
        }
        sigSeen.set(key, s);
        cleanSigs.push(s);
      }

      if (sigDups > 0) {
        writeJSON(config.paths.signals, cleanSigs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)));
        logger.info(`[DB-CLEAN] Removed ${sigDups} duplicate signal(s)`);
      }

      return { dupTrades: dupCount, dupSignals: sigDups };
    });
  },

  // ── API ERROR LOG ─────────────────────────────────────────────────────────
  apiErrors: {
    _path: './logs/api_errors.json',
    getAll() { return readJSON(db.apiErrors._path) || []; },
    async log(data) {
      return withLock(db.apiErrors._path, () => {
        const errors = db.apiErrors.getAll();
        errors.push({
          id:            uuidv4(),
          user_id:       String(data.user_id || ''),
          username:      data.username || '',
          time:          new Date().toISOString(),
          market_type:   data.market_type || '',
          error_code:    data.error_code || null,
          error_message: data.error_message || '',
          binance_code:  data.binance_code || null,
          binance_msg:   data.binance_msg || '',
        });
        if (errors.length > 500) errors.splice(0, errors.length - 500);
        writeJSON(db.apiErrors._path, errors);
        return true;
      });
    },
    recent(n = 50) {
      return db.apiErrors.getAll()
        .sort((a, b) => new Date(b.time) - new Date(a.time))
        .slice(0, n);
    },
  },

  // ── REFERRALS ─────────────────────────────────────────────────────────────
  referrals: {
    _path: './logs/referrals.json',
    getAll() { return readJSON(db.referrals._path) || []; },
    async log(data) {
      return withLock(db.referrals._path, () => {
        const refs = db.referrals.getAll();
        refs.push({
          id:            uuidv4(),
          referrer_id:   String(data.referrer_id || ''),
          referee_id:    String(data.referee_id  || ''),
          code:          data.code || '',
          referrer_days: data.referrer_days || 0,
          referee_days:  data.referee_days  || 0,
          time:          new Date().toISOString(),
        });
        if (refs.length > 2000) refs.splice(0, refs.length - 2000);
        writeJSON(db.referrals._path, refs);
        return true;
      });
    },
    forReferrer(referrerId) {
      return db.referrals.getAll()
        .filter((r) => String(r.referrer_id) === String(referrerId))
        .sort((a, b) => new Date(b.time) - new Date(a.time));
    },
    count() { return db.referrals.getAll().length; },
  },
};

// Convenience alias
db.trades.openForUser = (uid) => db.trades.forUser(uid).filter((t) => t.status === 'open');
db.trades.forUser     = (uid) => db.trades.getAll().filter((t) => String(t.user_id) === String(uid));

module.exports = db;
