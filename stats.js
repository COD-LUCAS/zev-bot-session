// stats.js — persistent stats: pair codes + QR scans (via store.js)

// Displayed starting numbers (base offset)
export const BASE = { pair: 70, qr: 70 };

export function createStats(store) {
  let cache = null;
  let chain = Promise.resolve();

  async function ensure() {
    if (!cache) cache = await store.getDoc('stats', { pair: 0, qr: 0, history: [] });
    return cache;
  }

  // Serialised so concurrent increments never lose a count.
  function bump(fn) {
    chain = chain.then(async () => {
      const c = await ensure();
      fn(c);
      c.history = (c.history || []).slice(0, 200);
      await store.setDoc('stats', c);
    }).catch(e => console.error('❌ Stats save error:', e.message));
    return chain;
  }

  return {
    // Call when the Pastebin upload succeeds in pair.js
    incrementPair(phoneNumber = null) {
      // Mask phone: show country code + last 4 digits only
      const masked = phoneNumber
        ? phoneNumber.replace(/(\d{1,3})(\d+)(\d{4})/, (_, cc, mid, last) => cc + '*'.repeat(mid.length) + last)
        : '****';
      return bump(c => {
        c.pair++;
        (c.history = c.history || []).unshift({ type: 'pair', phone: masked, time: new Date().toISOString() });
        console.log(`📊 Pair count: ${c.pair} (${masked})`);
      });
    },
    // Call when the QR session connects and the Pastebin upload succeeds in qr.js
    incrementQR() {
      return bump(c => {
        c.qr++;
        (c.history = c.history || []).unshift({ type: 'qr', phone: 'QR Scan', time: new Date().toISOString() });
        console.log(`📊 QR count: ${c.qr}`);
      });
    },
    async getStats() {
      const c = await ensure();
      return {
        pair:          c.pair,
        qr:            c.qr,
        total:         c.pair + c.qr,
        display_pair:  BASE.pair + c.pair,
        display_qr:    BASE.qr  + c.qr,
        display_total: BASE.pair + c.pair + BASE.qr + c.qr,
        history:       (c.history || []).slice(0, 30),
        last_updated:  new Date().toISOString()
      };
    }
  };
}
