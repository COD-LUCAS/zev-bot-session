// store.js — one small persistence layer for stats, plugins and the session log.
// MONGODB_URI set  -> MongoDB (official driver), survives Render restarts.
// MONGODB_URI unset -> JSON files in ./data (local runs).
//
//   getDoc(name, fallback) / setDoc(name, value)      single documents (stats, plugins)
//   insert(name, rec) / update(name, id, patch)       record lists (sessions)
//   find(name, { field, contains, limit })            newest first

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createJsonStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const cache = new Map();

  const file = (name) => path.join(dir, `${name}.json`);
  const load = (name, fallback) => {
    if (cache.has(name)) return cache.get(name);
    let v = fallback;
    try { v = JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch (_) {}
    cache.set(name, v);
    return v;
  };
  const save = (name, v) => {
    cache.set(name, v);
    const tmp = file(name) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
    fs.renameSync(tmp, file(name));
  };
  const clone = (v) => JSON.parse(JSON.stringify(v));

  return {
    mode: 'json',
    async getDoc(name, fallback) { return clone(load(name, fallback)); },
    async setDoc(name, value)    { save(name, clone(value)); },
    async insert(name, rec) {
      const list = load(name, []);
      list.unshift(clone(rec));
      save(name, list);
    },
    async update(name, id, patch) {
      const list = load(name, []);
      const rec = list.find(r => r.id === id);
      if (!rec) return false;
      Object.assign(rec, patch);
      save(name, list);
      return true;
    },
    async find(name, { field, contains, limit = 500 } = {}) {
      let list = load(name, []);
      if (field && contains) list = list.filter(r => String(r[field] ?? '').includes(contains));
      return clone(list.slice(0, limit));
    },
    async close() {}
  };
}

function createMongoStore(uri, dbName) {
  let dbPromise = null;
  let client = null;
  const db = () => {
    if (!dbPromise) {
      dbPromise = import('mongodb').then(async ({ MongoClient }) => {
        client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
        await client.connect();
        return client.db(dbName);
      });
      dbPromise.catch(() => { dbPromise = null; });   // allow a retry on the next call
    }
    return dbPromise;
  };
  const strip = ({ _id, ...rest }) => ({ ...rest, id: _id });

  return {
    mode: 'mongo',
    async getDoc(name, fallback) {
      const d = await (await db()).collection('docs').findOne({ _id: name });
      return d ? d.value : fallback;
    },
    async setDoc(name, value) {
      await (await db()).collection('docs').replaceOne({ _id: name }, { _id: name, value }, { upsert: true });
    },
    async insert(name, rec) {
      const { id, ...rest } = rec;
      await (await db()).collection(name).insertOne({ _id: id, ...rest });
    },
    async update(name, id, patch) {
      const r = await (await db()).collection(name).updateOne({ _id: id }, { $set: patch });
      return r.matchedCount > 0;
    },
    async find(name, { field, contains, limit = 500 } = {}) {
      const q = {};
      if (field && contains) q[field] = { $regex: contains.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
      const rows = await (await db()).collection(name).find(q).sort({ created_at: -1 }).limit(limit).toArray();
      return rows.map(strip);
    },
    async close() { if (client) await client.close(); }
  };
}

export function createStore({ mongoUri = process.env.MONGODB_URI, dataDir = path.join(__dirname, 'data'),
                              dbName = process.env.MONGODB_DB || 'xmegatron' } = {}) {
  return mongoUri ? createMongoStore(mongoUri, dbName) : createJsonStore(dataDir);
}
