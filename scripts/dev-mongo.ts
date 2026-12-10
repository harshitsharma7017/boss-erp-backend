import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

process.env.MONGOMS_VERSION ??= '8.0.17';

// Persistent single-node replica set so transactions work in local dev (no Docker needed).
const dbPath = resolve(import.meta.dirname, '../.dev-db');
mkdirSync(dbPath, { recursive: true });

const replSet = await MongoMemoryReplSet.create({
  replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger', dbName: 'boss' },
  instanceOpts: [{ port: 27017, dbPath, storageEngine: 'wiredTiger' }],
});

console.log(`MongoDB replica set running: mongodb://127.0.0.1:27017/boss?directConnection=true`);
console.log(`Data directory: ${dbPath}. Ctrl+C to stop.`);

const stop = async () => {
  await replSet.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
