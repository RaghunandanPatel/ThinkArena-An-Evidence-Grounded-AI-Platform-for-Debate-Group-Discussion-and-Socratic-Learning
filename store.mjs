import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
export const collections = ['users','sessions','sessionParticipants','turns','scores','facts','messages','connections','tokens','cache'];
const localPath = process.env.DEMO_DATA || '.thinkarena-data.json';
const client = process.env.MONGO_URL ? new MongoClient(process.env.MONGO_URL) : null;
const db = client ? (await client.connect()).db(process.env.MONGO_DB || 'thinkarena') : null;
let local = {};
if (!db) {
  try { local = JSON.parse(await readFile(localPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
if (db) {
  await Promise.all([
    db.collection('users').createIndex({email:1},{unique:true}),
    db.collection('connections').createIndex({pair:1},{unique:true}),
    db.collection('sessionParticipants').createIndex({sessionId:1,userId:1},{unique:true}),
    db.collection('tokens').createIndex({expires:1},{expireAfterSeconds:0}),
    db.collection('turns').createIndex({sessionId:1,at:1}),
    db.collection('facts').createIndex({sessionId:1,turnId:1}),
    db.collection('messages').createIndex({pair:1,at:1}),
  ]);
}

let writing = Promise.resolve();
function persist() {
  const task = writing.catch(() => {}).then(async () => {
    await writeFile(localPath + '.tmp', JSON.stringify(local), { mode: 0o600 });
    await rename(localPath + '.tmp', localPath);
  });
  writing = task;
  return task;
}
function rows(name) { return local[name] ||= []; }
function matches(row, filter) { return Object.entries(filter).every(([key,value]) => row[key] === value); }
export async function list(name, filter = {}, limit = 200) {
  if (db) return db.collection(name).find(filter).sort({at:-1}).limit(limit).toArray();
  return structuredClone(rows(name).filter(row => matches(row,filter)).sort((a,b) => (b.at || 0)-(a.at || 0)).slice(0,limit));
}
export async function one(name, filter) { return (await list(name,filter,1))[0]; }
export async function add(name, fields) {
  const value = { _id: randomUUID(), at: Date.now(), ...fields };
  if (db) await db.collection(name).insertOne(value);
  else {
    const unique = { users: 'email', connections: 'pair', cache: '_id', tokens: '_id', sessionParticipants: '_id' }[name];
    if (unique && rows(name).some(row => row[unique] === value[unique])) throw Object.assign(new Error('Duplicate'),{code:11000});
    rows(name).push(value);
    await persist();
  }
  return value;
}
export async function patch(name, filter, fields) {
  if (db) return db.collection(name).findOneAndUpdate(filter,{$set:fields},{returnDocument:'after'});
  const row = rows(name).find(item => matches(item, filter));
  if (!row) return null;
  Object.assign(row, fields);
  const result = structuredClone(row);
  await persist();
  return result;
}
export async function remove(name,filter) {
  if(db)return db.collection(name).findOneAndDelete(filter);
  const entries=rows(name);
  const index=entries.findIndex(row=>matches(row,filter));
  if(index<0)return null;
  const [entry]=entries.splice(index,1);
  await persist();
  return entry;
}
