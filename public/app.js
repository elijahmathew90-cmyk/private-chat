const $ = id => document.getElementById(id);
const show = id => document.querySelectorAll('section').forEach(s => s.hidden = s.id !== id);
let socket, me, unread = 0;

// textContent never interprets HTML, which is what blocks XSS.
function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function end(message) {
  show('wait'); $('status').textContent = message; $('again').hidden = false;
}

function connect(name) {
  const token = localStorage.getItem('token');
  if (!token && !name) return show('join');
  show('wait');
  socket?.disconnect();
  socket = io({ path: '/api/socket-io/socket.io', transports: ['websocket'], auth: token ? { token } : { name } });
  socket.on('token', t => { localStorage.setItem('token', t); socket.auth = { token: t }; });
  socket.on('pending', () => $('status').textContent = 'Waiting for approval');
  socket.on('denied', () => end('Request denied'));
  socket.on('removed', () => end('You were removed from the chat'));
  socket.on('approved', data => {
    me = data.me; show('chat');
    const stick = !list.childElementCount || atBottom();
    data.history.forEach(add);
    if (stick) toBottom();
  });
  socket.on('online', n => $('online').textContent = `${n} online`);
  socket.on('message', m => {
    const stick = atBottom() || m.user_id === me;
    add(m);
    if (stick) toBottom(); else $('jump').hidden = false;
    if (document.hidden && m.user_id !== me) document.title = `(${++unread}) Chat`;
  });
  socket.on('connect_error', err => {
    const problems = { invalid: '', name: 'Enter a name of 1 to 30 characters.', slow: 'Too many requests. Try again later.' };
    if (!localStorage.getItem('token') || err.message === 'invalid') {
      localStorage.removeItem('token'); show('join');
      $('joinError').textContent = problems[err.message] ?? 'Could not connect. Try again.';
    }
    else if (!socket.active) setTimeout(() => socket.connect(), 10000);
  });
}

const list = $('list');
const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
function toBottom() { list.scrollTop = list.scrollHeight; $('jump').hidden = true; }
function add(m) {
  if (list.querySelector(`[data-id="${m.id}"]`)) return;
  const time = new Date(m.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const box = el('div', null, m.user_id === me ? 'msg mine' : 'msg');
  box.append(el('small', `${m.name}, ${time}`), el('p', m.body));
  box.dataset.id = m.id;
  list.append(box);
}
list.onscroll = () => { if (atBottom()) $('jump').hidden = true; };
$('jump').onclick = toBottom;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { unread = 0; document.title = 'Chat'; }
});

function send() {
  const text = $('text').value;
  if (!text.trim()) return;
  if (!socket.connected) return $('sendError').textContent = 'Reconnecting. Try again in a moment.';
  $('send').disabled = true;
  socket.timeout(5000).emit('send', text, (timeout, error) => {
    $('send').disabled = false;
    $('sendError').textContent = timeout ? 'Message not confirmed. Check your connection.' : error || '';
    if (!timeout && !error) $('text').value = '';
  });
}
$('send').onclick = send;
$('text').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!$('send').disabled) send();
  }
};

$('ask').onclick = () => connect($('name').value.trim() || ' ');
$('name').onkeydown = e => { if (e.key === 'Enter') $('ask').click(); };
$('again').onclick = () => { localStorage.removeItem('token'); location.reload(); };

function rows(target, people, actions) {
  $(target).replaceChildren(...(people.length ? people.map(p => {
    const row = el('div', null, 'row');
    row.append(el('span', `${p.name} (#${p.id})`));
    actions.forEach(([label, action]) => {
      const b = el('button', label);
      b.onclick = () => socket.emit('admin:act', { id: p.id, action });
      row.append(b);
    });
    return row;
  }) : [el('p', 'Nobody here yet.')]));
}
function adminLogin() {
  show('login');
  $('enter').onclick = () => {
    socket?.disconnect();
    socket = io({ path: '/api/socket-io/socket.io', transports: ['websocket'], auth: { admin: $('pass').value } });
    socket.on('connect_error', e => {
      show('login');
      $('loginError').textContent = e.message === 'slow' ? 'Too many attempts. Wait 15 minutes.' : 'Could not sign in. Check the password.';
    });
    socket.on('admin:state', s => {
      show('admin');
      rows('pending', s.pending, [['Accept', 'accept'], ['Deny', 'deny']]);
      rows('members', s.members, [['Remove', 'remove']]);
    });
  };
  $('pass').onkeydown = e => { if (e.key === 'Enter') $('enter').click(); };
}

onhashchange = () => location.reload();
location.hash === '#admin' ? adminLogin() : connect();
