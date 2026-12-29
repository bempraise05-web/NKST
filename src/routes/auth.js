const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db');
const { requireAdmin } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!username || !password) {
    return res.status(400).json({ error: 'Enter your username and password.' });
  }

  try {
    const r = await pool.query(
      'SELECT id, username, full_name, password_hash FROM admins WHERE username = $1',
      [username]
    );
    const admin = r.rows[0];
    const ok = admin && (await bcrypt.compare(password, admin.password_hash));

    if (!ok) return res.status(401).json({ error: 'Wrong username or password.' });

    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Could not start session.' });
      req.session.adminId = admin.id;
      req.session.adminName = admin.full_name || admin.username;
      req.session.save((err2) =>
        err2
          ? res.status(500).json({ error: 'Could not start session.' })
          : res.json({ ok: true, name: req.session.adminName })
      );
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error. Please try again.' });
  }
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('nkst.sid');
    res.json({ ok: true });
  });
});

// GET /api/auth/me
router.get('/me', requireAdmin, (req, res) => {
  res.json({ id: req.session.adminId, name: req.session.adminName });
});

module.exports = router;
