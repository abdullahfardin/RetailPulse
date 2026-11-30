require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { initDatabase } = require('./config/database');

const authRoutes = require('./routes/authRoutes');
const productRoutes = require('./routes/productRoutes');
const salesRoutes = require('./routes/salesRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const agentRoutes = require('./routes/agentRoutes');
const forecastRoutes = require('./routes/forecastRoutes');
const importRoutes = require('./routes/importRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serverless platforms (Vercel) import the app without calling startServer(),
// so make sure the schema/seed exists before the first API request is handled.
let dbReady = null;
app.use('/api', (req, res, next) => {
  if (!dbReady) {
    dbReady = initDatabase().catch(err => {
      dbReady = null; // allow a retry on the next request
      throw err;
    });
  }
  dbReady.then(() => next(), next);
});

// Serve static frontend assets (on Vercel, public/** is served by the CDN instead)
app.use(express.static(path.join(__dirname, '..', 'public')));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    system: 'RetailPulse API',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/sales', salesRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/forecast', forecastRoutes);
app.use('/api/import', importRoutes);

// Fallback for Single-Page Application behavior
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api')) {
    return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  }
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ success: false, error: 'API endpoint not found' });
  }
  next();
});

// Global error handling middleware
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return res.status(err.status || 400).json({
      success: false,
      error: err.type === 'entity.too.large' ? 'Request body is too large.' : 'Malformed JSON in request body.'
    });
  }
  console.error('[Unhandled Error]:', err);
  res.status(500).json({
    success: false,
    error: 'An unexpected internal server error occurred.'
  });
});

// Start server after verifying database
async function startServer() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`====================================================`);
      console.log(` RetailPulse Backend Server Running!`);
      console.log(` URL: http://localhost:${PORT}`);
      console.log(` Environment: ${process.env.NODE_ENV || 'development'}`);
      console.log(` Database: Neon Postgres (branch: ${process.env.NEON_BRANCH || 'unknown'})`);
      console.log(` Auth & Product Modules: ACTIVE (Abdullah Al Junaed)`);
      console.log(` Sales & Billing Module: ACTIVE (Nazrin Sultana Omi)`);
      console.log(` Dashboard & Analytics:  ACTIVE (Md Ebrahim Hossen)`);
      console.log(`====================================================`);
    });
  } catch (err) {
    console.error('Failed to start RetailPulse server:', err);
    process.exit(1);
  }
}

// If invoked directly, start server
if (require.main === module) {
  startServer();
}

// Default export is the Express app (required by Vercel); named exports kept for tests/scripts.
module.exports = app;
module.exports.app = app;
module.exports.startServer = startServer;
