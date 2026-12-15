const $ = id => document.getElementById(id);
const list = $('list');
let socket, unread = 0;
const uid = Number(localStorage.getItem('uid')) || Math.floor(Math.random() * 1e9) + 1;
localStorage.setItem('uid', uid);

const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
function toBottom() { list.scrollTop = list.scrollHeight; $('jump').hidden = true; }

// textContent keeps messages as plain text, never HTML.
function add(m) {
  if (list.querySelector(`[data-id="${m.id}"]`)) return;
  const box = document.createElement('div');
  box.className = m.user_id === uid ? 'msg mine' : 'msg';
  box.dataset.id = m.id;
  const small = document.createElement('small');
  small.textContent = `${m.name}, ${new Date(m.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  const p = document.createElement('p');
  p.textContent = m.body;
  box.append(small, p);
  list.append(box);
}

function join(name) {
  localStorage.setItem('name', name);
  $('join').hidden = true;
  $('chat').hidden = false;
  socket = io({ path: '/api/socket-io/socket.io', transports: ['websocket'], auth: { name, uid } });
  socket.on('history', messages => {
    const stick = !list.childElementCount || atBottom();
    messages.forEach(add);
    if (stick) toBottom();
  });
  socket.on('message', m => {
    const stick = atBottom() || m.user_id === uid;
    add(m);
    if (stick) toBottom(); else $('jump').hidden = false;
    if (document.hidden && m.user_id !== uid) document.title = `(${++unread}) Chat`;
  });
  socket.on('online', names => $('online').textContent = `${names.length} online: ${names.join(', ')}`);
  socket.on('problem', text => $('sendError').textContent = text);
  socket.on('connect', () => $('sendError').textContent = '');
  socket.on('connect_error', e => $('sendError').textContent = 'Cannot connect: ' + e.message);
  socket.on('disconnect', () => $('online').textContent = 'Reconnecting…');
}

function send() {
  const text = $('text').value;
  if (!text.trim()) return;
  if (!socket.connected) return $('sendError').textContent = 'Not connected yet.';
  $('send').disabled = true;
  socket.timeout(5000).emit('send', text, (timeout, error) => {
    $('send').disabled = false;
    $('sendError').textContent = timeout ? 'Message not confirmed.' : error || '';
    if (!timeout && !error) $('text').value = '';
  });
}
$('send').onclick = send;
$('text').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!$('send').disabled) send(); }
};
$('jump').onclick = toBottom;
list.onscroll = () => { if (atBottom()) $('jump').hidden = true; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) { unread = 0; document.title = 'Chat'; } });
$('ask').onclick = () => { const name = $('name').value.trim(); if (name) join(name); };
$('name').onkeydown = e => { if (e.key === 'Enter') $('ask').click(); };
if (localStorage.getItem('name')) join(localStorage.getItem('name'));
