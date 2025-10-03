// web/app.js
const apiBase = '/api';
function setToken(token) { localStorage.setItem('token', token); }
function getToken(){ return localStorage.getItem('token'); }
function authHeaders(){ const t = getToken(); return t ? { 'Authorization': 'Bearer ' + t } : {}; }

document.getElementById('btnRegister').addEventListener('click', async () => {
  const email = document.getElementById('regEmail').value;
  const password = document.getElementById('regPass').value;
  const res = await fetch(`${apiBase}/register`, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({email,password}) });
  const data = await res.json();
  if (data.token) { setToken(data.token); initAccount(); } else alert(JSON.stringify(data));
});

document.getElementById('btnLogin').addEventListener('click', async () => {
  const email = document.getElementById('loginEmail').value;
  const password = document.getElementById('loginPass').value;
  const res = await fetch(`${apiBase}/login`, { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({email,password}) });
  const data = await res.json();
  if (data.token) { setToken(data.token); initAccount(); } else alert(JSON.stringify(data));
});

document.getElementById('btnLogout').addEventListener('click', () => {
  localStorage.removeItem('token');
  location.reload();
});

async function initAccount(){
  const token = getToken();
  if (!token) return;
  document.getElementById('auth').classList.add('hidden');
  document.getElementById('account').classList.remove('hidden');
  // fetch me
  const res = await fetch(`${apiBase}/me`, { headers: { ...authHeaders() } });
  const me = await res.json();
  if (me.error) { alert(JSON.stringify(me)); return; }
  document.getElementById('userInfo').innerText = `Logged in as ${me.email} — Paid: ${me.paid ? 'yes' : 'no'}`;
  if (!me.paid) {
    document.getElementById('paymentArea').classList.remove('hidden');
  } else {
    document.getElementById('paymentArea').classList.add('hidden');
  }
  loadClients();
}

document.getElementById('btnPay').addEventListener('click', async () => {
  const res = await fetch(`${apiBase}/create-checkout-session`, { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }});
  const data = await res.json();
  if (data.url) {
    // redirect to Stripe Checkout
    window.location.href = data.url;
  } else {
    alert(JSON.stringify(data));
  }
});

document.getElementById('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('name').value;
  const address = document.getElementById('address').value;
  const res = await fetch(`${apiBase}/clients`, {
    method: 'POST',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, address })
  });
  const data = await res.json();
  if (data.error) {
    document.getElementById('result').innerText = JSON.stringify(data);
  } else {
    document.getElementById('result').innerHTML = `<h3>Client ${data.name} created</h3>
      <a download="${data.id}.conf" href="data:application/octet-stream,${encodeURIComponent(data.conf)}">Download conf</a>
      <div><img src="${data.qr}" alt="QR"/></div>`;
    loadClients();
  }
});

async function loadClients(){
  const res = await fetch(`${apiBase}/clients`, { headers: { ...authHeaders() }});
  const rows = await res.json();
  const ul = document.getElementById('clients');
  ul.innerHTML = '';
  if (rows && Array.isArray(rows)) {
    rows.forEach(r => {
      const li = document.createElement('li');
      li.textContent = `${r.name} — created ${new Date(r.created_at).toLocaleString()} — revoked:${r.revoked}`;
      ul.appendChild(li);
    });
  } else {
    ul.innerHTML = '<li>No clients or unable to fetch</li>';
  }
}

// auto init if token present
if (getToken()) initAccount();

// Optionally: parse URL for ?payment=success and inform user to wait a minute for webhook to mark paid.
