// sessions.js — admin session log: one record per pairing attempt.
// Stores number, method, pairing code, times, status and, once linked, the session ID
// (admin panel only; it gives full access to that WhatsApp account). Never the creds themselves.
//   status: pending | linked | failed | expired

import crypto from 'crypto';

const NAME = 'sessions';

export function createSessionLog(store) {
  return {
    async create({ number = null, method, code = null }) {
      const id = crypto.randomUUID();
      try {
        await store.insert(NAME, {
          id, number, method, code,
          created_at: new Date().toISOString(),
          linked_at: null,
          status: 'pending'
        });
      } catch (e) { console.error('❌ Session log error:', e.message); }
      return id;
    },
    async update(id, patch) {
      try { await store.update(NAME, id, patch); }
      catch (e) { console.error('❌ Session log error:', e.message); }
    },
    async list({ q = '', limit = 500 } = {}) {
      const digits = String(q).replace(/\D/g, '');
      return store.find(NAME, { field: 'number', contains: digits || undefined, limit });
    }
  };
}
