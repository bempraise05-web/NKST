require('dotenv').config();
const path = require('path');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const pool = require('./db');
const authRoutes = require('./routes/auth');
const memberRoutes = require('./routes/members');
const purposeRoutes = require('./routes/purposes');
const paymentRoutes = require('./routes/payments');
const expenseRoutes = require('./routes/expenses');
const dashboardRoutes = require('./routes/dashboard');
const { requireAdminPage } = require('./middleware/auth');
const { getLedger } = require('./lib/statements');
const { requireAdmin } = require('./middleware/auth');

if (!process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET is missing in .env. Add it and restart.');
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Login sessions, stored in the database so you stay signed in after restarts
app.use(
  session({
    name: 'nkst.sid', // own cookie name so it doesn't clash with your other localhost projects
    store: new PgSession({ pool, tableName: 'admin_sessions' }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 8 * 60 * 60 * 1000, // 8 hours
    },
  })
);

// Static files (CSS, JS)
app.use(express.static(path.join(__dirname, '..', 'public')));

// Pages
const pages = path.join(__dirname, '..', 'pages');
const page = (file) => (req, res) => res.sendFile(path.join(pages, file));

app.get('/', (req, res) => res.redirect(req.session.adminId ? '/dashboard' : '/login'));
app.get('/login', (req, res) =>
  req.session.adminId ? res.redirect('/dashboard') : res.sendFile(path.join(pages, 'login.html'))
);
app.get('/dashboard', requireAdminPage, page('dashboard.html'));
app.get('/members', requireAdminPage, page('members.html'));
app.get('/members/:id', requireAdminPage, page('member.html'));
app.get('/ledger', requireAdminPage, page('ledger.html'));
app.get('/api/ledger', requireAdmin, async (req, res) => res.json(await getLedger()));
app.get('/purposes', requireAdminPage, page('purposes.html'));
app.get('/purposes/:id', requireAdminPage, page('purpose.html'));

// API
app.use('/api/auth', authRoutes);
app.use('/api/members', memberRoutes);
app.use('/api/purposes', purposeRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/expenses', expenseRoutes);
app.use('/api/dashboard', dashboardRoutes);

// Connection check
app.get('/api/health', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT NOW() AS server_time, (SELECT COUNT(*) FROM admins) AS admin_count'
    );
    res.json({ ok: true, ...r.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Errors: show clear messages for known problems, hide details of unexpected ones
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({
    error: status === 500 ? 'Server error. Please try again.' : err.message,
    ...(err.extra || {}),
  });
});

const PORT = process.env.PORT || 4100;
app.listen(PORT, () => {
  console.log(`NKST Records running on http://localhost:${PORT}`);
});
