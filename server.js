\
/**
 * api/server.js
 * Node.js API for managing users, Stripe checkout, and WireGuard clients.
 * - JWT auth
 * - SQLite storage (api/data/db.sqlite)
 * - Stripe Checkout + webhook (checkout.session.completed)
 *
 * IMPORTANT: Configure environment variables (see .env.example).
 */

const express = require('express');
const fs = require('fs');
const cp = require('child_process');
const Database = require('better-sqlite3');
const { nanoid } = require('nanoid');
const QRCode = require('qrcode');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');

const app = express();

// We capture raw body for webhook signature verification while parsing JSON for normal routes
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));

// Environment
const JWT_SECRET = process.env.JWT_SECRET || 'change_me_long_secret';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const STRIPE_PRICE_ID = process.env.STRIPE_PRICE_ID || '';
const SERVERURL = process.env.SERVERURL || 'your.vpn.domain';
const SERVERPORT = process.env.SERVERPORT || '51820';

const stripe = STRIPE_SECRET_KEY ? Stripe(STRIPE_SECRET_KEY) : null;

// Prepare data directory and DB
const DATA_DIR = './data';
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
const db = new Database('./data/db.sqlite');
db.exec(`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  paid INTEGER DEFAULT 0,
  is_admin INTEGER DEFAULT 0,
  created_at INTEGER
)`);
db.exec(`CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  userid TEXT,
  name TEXT,
  conf_path TEXT,
  created_at INTEGER,
  revoked INTEGER DEFAULT 0,
  FOREIGN KEY(userid) REFERENCES users(id)
)`);

// Helper to run shell commands
function execCmd(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    cp.exec(cmd, opts, (err, stdout, stderr) => {
      if (err) return reject({ err, stderr: stderr ? stderr.toString() : '' });
      resolve(stdout ? stdout.toString() : '');
    });
  });
}

// --- Auth helpers
function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function authMiddleware(requirePaid = true) {
  return (req, res, next) => {
    const auth = req.headers.authorization;
    if (!auth) return res.status(401).json({ error: 'missing token' });
    const parts = auth.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') return res.status(401).json({ error: 'invalid auth header' });
    const token = parts[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      const user = db.prepare('SELECT id, email, paid, is_admin FROM users WHERE id=?').get(decoded.id);
      if (!user) return res.status(401).json({ error: 'user not found' });
      req.user = user;
      if (requirePaid && !user.paid && !user.is_admin) return res.status(403).json({ error: 'payment required' });
      next();
    } catch (e) {
      return res.status(401).json({ error: 'invalid token', detail: e.message });
    }
  };
}

// --- Auth routes
app.post('/api/register', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'email and password required' });
    const exists = db.prepare('SELECT id FROM users WHERE email=?').get(email);
    if (exists) return res.status(400).json({ error: 'email already registered' });
    const id = nanoid(12);
    const hash = bcrypt.hashSync(password, 10);
    db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(id, email, hash, Date.now());
    const token = signToken({ id, email });
    res.json({ id, email, token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  }
});

app.post('/api/login', (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'email and password required' });
    const row = db.prepare('SELECT id, password_hash, paid, is_admin FROM users WHERE email=?').get(email);
    if (!row) return res.status(400).json({ error: 'invalid credentials' });
    const ok = bcrypt.compareSync(password, row.password_hash);
    if (!ok) return res.status(400).json({ error: 'invalid credentials' });
    const token = signToken({ id: row.id, email });
    res.json({ id: row.id, email, paid: row.paid, is_admin: row.is_admin, token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'internal error' });
  }
});

// --- Stripe checkout session
app.post('/api/create-checkout-session', authMiddleware(false), async (req, res) => {
  if (!STRIPE_PRICE_ID) return res.status(500).json({ error: 'server not configured with STRIPE_PRICE_ID' });
  if (!stripe) return res.status(500).json({ error: 'stripe not configured on server' });
  try {
    const domain = `https://${SERVERURL}`;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{ price: STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${domain}/?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${domain}/?payment=cancel`,
      metadata: { user_id: req.user.id },
    });
    res.json({ url: session.url, id: session.id });
  } catch (err) {
    console.error('stripe error', err);
    res.status(500).json({ error: 'stripe error', detail: err.message });
  }
});

// --- Stripe webhook
app.post('/api/webhook', (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    if (STRIPE_WEBHOOK_SECRET && stripe) {
      event = stripe.webhooks.constructEvent(req.rawBody, sig, STRIPE_WEBHOOK_SECRET);
    } else {
      event = JSON.parse(req.rawBody.toString());
    }
  } catch (err) {
    console.error('Webhook signature verification failed.', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = session.metadata && session.metadata.user_id;
    try {
      if (userId) {
        db.prepare('UPDATE users SET paid=1 WHERE id=?').run(userId);
        console.log('Marked user paid:', userId);
      } else {
        console.log('No user metadata in session:', session.id);
      }
    } catch (e) {
      console.error('Failed to mark user paid:', e);
    }
  }

  res.json({ received: true });
});

// --- Client creation (paid users)
app.post('/api/clients', authMiddleware(true), async (req, res) => {
  try {
    const { name, address } = req.body;
    if (!name || !address) return res.status(400).json({ error: 'name and address required' });
    const id = nanoid(10);

    // Get server public key (try wg show, else compute from config)
    let serverPub = '';
    try {
      serverPub = cp.execSync('wg show wg0 public-key').toString().trim();
    } catch (e) {
      try {
        const conf = fs.readFileSync('/wg-config/wg0.conf', 'utf8');
        const m = conf.match(/PrivateKey\\s*=\\s*(.+)/);
        if (m) {
          const priv = m[1].trim();
          serverPub = cp.execSync(`echo '${priv}' | wg pubkey`).toString().trim();
        }
      } catch (ee) {}
    }

    const clientConfPath = `/usr/src/app/data/${id}.conf`;
    // create client conf using helper script
    await execCmd(`/bin/bash /usr/src/app/wg-client-gen.sh ${id} ${serverPub} ${SERVERURL} 0.0.0.0/0 ${SERVERPORT} ${address}`, { timeout: 20000 });

    const confContent = fs.readFileSync(clientConfPath, 'utf8');
    const privMatch = confContent.match(/PrivateKey\\s*=\\s*(.+)/);
    if (!privMatch) throw new Error('client private key not found');
    const clientPriv = privMatch[1].trim();
    const clientPub = cp.execSync(`echo '${clientPriv}' | wg pubkey`).toString().trim();

    // Try to add peer with wg set
    try {
      await execCmd(`wg set wg0 peer ${clientPub} allowed-ips ${address}`);
    } catch (e) {
      // fallback: append to server conf and restart wg-quick
      const peerBlock = `

# peer ${id}
[Peer]
PublicKey = ${clientPub}
AllowedIPs = ${address}
`;
      fs.appendFileSync('/wg-config/wg0.conf', peerBlock);
      await execCmd('wg-quick down /wg-config/wg0.conf || true');
      await execCmd('wg-quick up /wg-config/wg0.conf');
    }

    // store in DB
    db.prepare('INSERT INTO clients (id, userid, name, conf_path, created_at) VALUES (?, ?, ?, ?, ?)').run(id, req.user.id, name, clientConfPath, Date.now());

    const confText = fs.readFileSync(clientConfPath, 'utf8');
    const qr = await QRCode.toDataURL(confText);
    res.json({ id, name, conf: confText, qr });
  } catch (err) {
    console.error('create client error', err);
    res.status(500).json({ error: 'internal error', detail: (err && err.stderr) ? err.stderr : String(err) });
  }
});

app.get('/api/me', authMiddleware(false), (req, res) => {
  res.json({ id: req.user.id, email: req.user.email, paid: req.user.paid, is_admin: req.user.is_admin });
});

app.get('/api/clients', authMiddleware(true), (req, res) => {
  const rows = db.prepare('SELECT id, name, created_at, revoked FROM clients WHERE userid=?').all(req.user.id);
  res.json(rows);
});

app.post('/api/clients/:id/revoke', authMiddleware(true), async (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT * FROM clients WHERE id=? AND userid=?').get(id, req.user.id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const conf = fs.readFileSync(row.conf_path, 'utf8');
  const privMatch = conf.match(/PrivateKey\\s*=\\s*(.+)/);
  if (!privMatch) return res.status(500).json({ error: 'client conf malformed' });
  const priv = privMatch[1].trim();
  const pub = cp.execSync(`echo '${priv}' | wg pubkey`).toString().trim();
  try {
    await execCmd(`wg set wg0 peer ${pub} remove`);
  } catch (e) {
    // fallback: remove peer block from wg0.conf and restart
    let serverConf = fs.readFileSync('/wg-config/wg0.conf', 'utf8');
    serverConf = serverConf.replace(new RegExp(`# peer ${id}[\\s\\S]*?\\n`, 'g'), '');
    fs.writeFileSync('/wg-config/wg0.conf', serverConf);
    await execCmd('wg-quick down /wg-config/wg0.conf || true');
    await execCmd('wg-quick up /wg-config/wg0.conf');
  }
  db.prepare('UPDATE clients SET revoked=1 WHERE id=?').run(id);
  res.json({ revoked: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`API listening on ${PORT}`));
