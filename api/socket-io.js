import http from 'node:http';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import pg from 'pg';

const { ADMIN_PASSWORD, DATABASE_URL, REDIS_URL } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) throw new Error('Set ADMIN_PASSWORD (12+ characters).');

const db = new pg.Pool({ connectionString: DATABASE_URL, max: 5 });
db.on('error', console.error);
const q = async (sql, args) => (await db.query(sql, args)).rows;

// Redis carries events between Vercel instances and holds the rate limits.
const redis = new Redis(REDIS_URL);
const sub = redis.duplicate();
redis.on('error', console.error);
sub.on('error', console.error);

const server = http.createServer();
const io = new Server(server, { path: '/api/socket-io/socket.io', maxHttpBufferSize: 8192, adapter: createAdapter(redis, sub) });

const sha = s => crypto.createHash('sha256').update(s).digest();
async function allow(key, max, seconds) {
  const n = await redis.incr('rl:' + key);
  if (n === 1) await redis.expire('rl:' + key, seconds);
  return n <= max;
}
const history = async () => (await q('SELECT * FROM messages ORDER BY id DESC LIMIT 50')).reverse()
  .map(m => ({ ...m, ts: Number(m.ts) }));
const adminState = async () => ({
  pending: await q("SELECT id,name FROM users WHERE status='pending' ORDER BY id"),
  members: await q("SELECT id,name FROM users WHERE status='approved' ORDER BY name")
});
const pushAdmin = async () => io.to('admins').emit('admin:state', await adminState());
const online = async () => {
  const sockets = await io.in('chat').fetchSockets();
  io.to('chat').emit('online', new Set(sockets.map(s => s.data.uid)).size);
};

io.use(async (socket, next) => {
  try {
    const ip = socket.handshake.headers['x-real-ip'] || socket.handshake.address;
    if (!await allow('conn:' + ip, 600, 60)) return next(new Error('slow'));
    const { token, admin, name } = socket.handshake.auth || {};
    if (typeof admin === 'string') {
      if (!await allow('admin:' + ip, 20, 900)) return next(new Error('slow'));
      if (!crypto.timingSafeEqual(sha(admin), sha(ADMIN_PASSWORD))) return next(new Error('invalid'));
      socket.data.admin = true;
    } else if (typeof token === 'string') {
      const [user] = await q('SELECT id FROM users WHERE token_hash=$1', [sha(token).toString('hex')]);
      if (!user) return next(new Error('invalid'));
      socket.data.uid = user.id;
    } else {
      // Join request: the new token is useless until approved.
      const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
      if (!clean || clean.length > 30) return next(new Error('name'));
      const [{ n }] = await q("SELECT COUNT(*)::int n FROM users WHERE status='pending'");
      if (n >= 30 || !await allow('join:' + ip, 5, 3600)) return next(new Error('slow'));
      const fresh = crypto.randomBytes(32).toString('hex');
      const [user] = await q("INSERT INTO users(name,token_hash,status) VALUES($1,$2,'pending') RETURNING id",
        [clean, sha(fresh).toString('hex')]);
      socket.data.uid = user.id;
      socket.data.fresh = fresh;
    }
    next();
  } catch (e) { console.error(e); next(new Error('server')); }
});

const safe = fn => (...args) => fn(...args).catch(console.error);

io.on('connection', safe(async socket => {
  if (socket.data.admin) {
    socket.join('admins');
    socket.on('admin:act', safe(async data => {
      const { id, action } = data || {};
      const rule = { accept: ['pending', 'approved'], deny: ['pending', 'denied'], remove: ['approved', 'removed'] }[action];
      if (!rule || !Number.isInteger(id)) return;
      const rows = await q('UPDATE users SET status=$1 WHERE id=$2 AND status=$3 RETURNING id', [rule[1], id, rule[0]]);
      if (!rows.length) return;
      const room = 'u:' + id;
      if (action === 'accept') {
        io.in(room).socketsJoin('chat');
        io.to(room).emit('approved', { me: id, history: await history() });
      } else {
        io.to(room).emit(rule[1]);
        io.in(room).disconnectSockets(true);
      }
      await online();
      await pushAdmin();
    }));
    socket.emit('admin:state', await adminState());
    return;
  }

  const uid = socket.data.uid;
  const getUser = async () => (await q('SELECT * FROM users WHERE id=$1', [uid]))[0];
  socket.join('u:' + uid);
  socket.on('disconnect', safe(online));
  socket.on('send', async (text, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const u = await getUser(); // re-checked on every message
      if (u?.status !== 'approved') return reply('You are not allowed to send messages.');
      if (typeof text !== 'string' || !text.trim() || text.length > 500) return reply('Messages must be 1 to 500 characters.');
      if (!await allow('msg:' + uid, 8, 10)) return reply('Slow down a little.');
      const [m] = await q('INSERT INTO messages(user_id,name,body,ts) VALUES($1,$2,$3,$4) RETURNING *',
        [uid, u.name, text.trim(), Date.now()]);
      io.to('chat').emit('message', { ...m, ts: Number(m.ts) });
      reply();
    } catch (e) { console.error(e); reply('Could not send. Try again.'); }
  });

  if (socket.data.fresh) { socket.emit('token', socket.data.fresh); pushAdmin().catch(console.error); }
  const user = await getUser();
  if (user.status === 'approved') {
    socket.join('chat');
    socket.emit('approved', { me: uid, history: await history() });
    await online();
  } else if (user.status === 'pending') socket.emit('pending');
  else { socket.emit(user.status); socket.disconnect(true); }
}));

export default server;
