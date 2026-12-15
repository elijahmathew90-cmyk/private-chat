import http from 'node:http';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import pg from 'pg';

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
db.on('error', console.error);
const redis = new Redis(process.env.REDIS_URL);
const sub = redis.duplicate();
redis.on('error', console.error);
sub.on('error', console.error);

const server = http.createServer();
const io = new Server(server, { path: '/api/socket-io/socket.io', maxHttpBufferSize: 8192,
  adapter: createAdapter(redis, sub) });

// Creates the table if schema.sql was never run.
const createTable = () => db.query(`CREATE TABLE IF NOT EXISTS messages(id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL, ts BIGINT NOT NULL)`);

async function allow(key, max, seconds) {
  const n = await redis.incr('rl:' + key);
  if (n === 1) await redis.expire('rl:' + key, seconds);
  return n <= max;
}
async function online() {
  const sockets = await io.fetchSockets();
  io.emit('online', [...new Map(sockets.map(s => [s.data.uid, s.data.name])).values()]);
}

io.on('connection', async socket => {
  const { name, uid } = socket.handshake.auth || {};
  const clean = typeof name === 'string' ? name.trim().slice(0, 30) : '';
  if (!clean || !Number.isInteger(uid) || uid < 1 || uid > 2000000000) return socket.disconnect(true);
  socket.data = { name: clean, uid };
  const ip = socket.handshake.headers['x-real-ip'] || socket.handshake.address;

  socket.on('disconnect', () => online().catch(console.error));
  socket.on('send', async (text, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (typeof text !== 'string' || !text.trim() || text.length > 500) return reply('Messages must be 1 to 500 characters.');
      // Per person, plus a looser limit per network (a whole household can share one).
      if (!await allow('msg:' + uid, 8, 10) || !await allow('ip:' + ip, 60, 10)) return reply('Slow down a little.');
      const { rows: [m] } = await db.query('INSERT INTO messages(user_id,name,body,ts) VALUES($1,$2,$3,$4) RETURNING *',
        [uid, clean, text.trim(), Date.now()]);
      io.emit('message', { ...m, ts: Number(m.ts) });
      reply();
    } catch (e) { console.error(e); reply('Could not send. Try again.'); }
  });

  try {
    await createTable();
    const { rows } = await db.query('SELECT * FROM messages ORDER BY id DESC LIMIT 50');
    socket.emit('history', rows.reverse().map(m => ({ ...m, ts: Number(m.ts) })));
    await online();
  } catch (e) { console.error(e); socket.emit('problem', 'Database or Redis error. Check Vercel Logs.'); }
});

export default server;
