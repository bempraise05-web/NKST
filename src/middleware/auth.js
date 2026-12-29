// For API routes: reply 401 if not logged in
function requireAdmin(req, res, next) {
  if (req.session.adminId) return next();
  res.status(401).json({ error: 'Please log in.' });
}

// For pages: send to the login page if not logged in
function requireAdminPage(req, res, next) {
  if (req.session.adminId) return next();
  res.redirect('/login');
}

module.exports = { requireAdmin, requireAdminPage };
