/* ══════════════════════════════════════════════════════════
   NeViS — server.js  v3.0  (Enterprise Edition)
   ─────────────────────────────────────────────────────────
   Stack:
     Express · MongoDB (Mongoose) · JWT (access + refresh)
     Helmet · CORS whitelist · HPP · Mongo-sanitize
     express-rate-limit · express-validator
     Winston (structured logging + daily rotation)
     Morgan (HTTP logs → Winston) · Compression
     Cookie-parser · UUID request tracing
     Nodemailer (pooled SMTP) · bcryptjs (cost 12)
   ─────────────────────────────────────────────────────────
   Architecture:
     config/     — logger, database
     middleware/ — auth, errorHandler, rateLimiter,
                   requestId, validate
     models/     — User (full-featured schema)
     routes/     — auth (9 endpoints)
     services/   — emailService, tokenService
     utils/      — ApiError, asyncHandler
══════════════════════════════════════════════════════════ */

/* ── Load .env first ── */
require("dotenv").config();

/* Database-backed authentication is enabled only when its secrets exist. */
const AUTH_BACKEND_READY = Boolean(
  process.env.MONGO_URI && process.env.JWT_SECRET && process.env.JWT_REFRESH_SECRET
);

const express           = require("express");
const cors              = require("cors");
const helmet            = require("helmet");
const morgan            = require("morgan");
const compression       = require("compression");
const cookieParser      = require("cookie-parser");
const mongoSanitize     = require("express-mongo-sanitize");
const hpp               = require("hpp");
const path              = require("path");

const logger            = require("./logger");
const { connectDB, disconnectDB } = require("./database");
const { globalLimiter } = require("./rateLimiter");
const requestId         = require("./requestId");
const errorHandler      = require("./errorHandler");

const authRoutes        = require("./routes_auth");
const contactRoutes     = require("./contact");

const app = express();

/* ══════════════════════════════════════════════════════════
   TRUST PROXY
   Required for correct IP detection behind Nginx / cloud LBs
══════════════════════════════════════════════════════════ */
app.set("trust proxy", 1);

/* ══════════════════════════════════════════════════════════
   REQUEST ID  (attach before anything else)
══════════════════════════════════════════════════════════ */
app.use(requestId);

/* Normalize legacy links that still include the repository's html/ folder. */
app.use((req, res, next) => {
  if (req.path === "/html" || req.path.startsWith("/html/")) {
    const target = req.originalUrl.replace(/^\/html(?=\/|$)/, "") || "/";
    return res.redirect(308, target);
  }
  next();
});

/* ══════════════════════════════════════════════════════════
   SECURITY HEADERS  (Helmet)
══════════════════════════════════════════════════════════ */
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc:  ["'self'"],
        scriptSrc:   ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
        // Existing pages use inline onclick handlers; allow those attributes while keeping script sources restricted.
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc:    ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdnjs.cloudflare.com"],
        fontSrc:     ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
        imgSrc:      ["'self'", "data:", "https:"],
        connectSrc:  ["'self'"],
        frameSrc:    ["'none'"],
        objectSrc:   ["'none'"],
        upgradeInsecureRequests: process.env.NODE_ENV === "production" ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    hsts: process.env.NODE_ENV === "production"
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
  })
);

/* ══════════════════════════════════════════════════════════
   CORS
══════════════════════════════════════════════════════════ */
const allowedOrigins = (
  process.env.ALLOWED_ORIGINS || "http://localhost:5500,http://127.0.0.1:5500"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const requestOrigin = req.get("Origin");
  let sameOrigin = false;
  if (requestOrigin) {
    try {
      sameOrigin = new URL(requestOrigin).host.toLowerCase() === req.get("host").toLowerCase();
    } catch {}
  }

  cors({
    origin: (origin, cb) => {
      // Allow same-origin production requests and explicitly approved external origins.
      if (!origin || allowedOrigins.includes(origin) || (sameOrigin && origin === requestOrigin)) {
        return cb(null, true);
      }
      logger.warn("CORS blocked", { origin });
      cb(new Error(`CORS policy does not allow origin: ${origin}`));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
  })(req, res, next);
});

/* ══════════════════════════════════════════════════════════
   BODY PARSING & SANITIZATION
══════════════════════════════════════════════════════════ */
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));

/* Strip MongoDB operators ($, .) from request body/params/query */
app.use(mongoSanitize({ replaceWith: "_", onSanitize: ({ req, key }) =>
  logger.warn("Mongo injection attempt blocked", { key, ip: req.ip, requestId: req.id })
}));

/* Prevent HTTP Parameter Pollution */
app.use(hpp());

/* ══════════════════════════════════════════════════════════
   HTTP LOGGING  (Morgan → Winston)
══════════════════════════════════════════════════════════ */
app.use(
  morgan(
    process.env.NODE_ENV === "production" ? "combined" : "dev",
    { stream: logger.stream }
  )
);

/* ══════════════════════════════════════════════════════════
   GLOBAL RATE LIMIT
══════════════════════════════════════════════════════════ */
app.use(globalLimiter);

/* ══════════════════════════════════════════════════════════
   STATIC FILES
══════════════════════════════════════════════════════════ */
const PRIVATE_SOURCE_FILES = new Set([
  "ApiError.js", "asyncHandler.js", "auth.js", "contact.js", "database.js",
  "emailService.js", "errorHandler.js", "logger.js", "middleware_auth.js",
  "models_User.js", "package.json", "rateLimiter.js", "requestId.js",
  "routes_auth.js", "server.js", "tokenService.js", "validate.js",
  "env.example", "BUG_FIXES.md", "README.md",
]);

app.use((req, res, next) => {
  let pathname = req.path;
  try { pathname = decodeURIComponent(pathname); } catch {}
  const filename = path.basename(pathname);
  if (PRIVATE_SOURCE_FILES.has(filename) || pathname.startsWith("/mnt/") || filename.endsWith(".md")) {
    return res.sendStatus(404);
  }
  next();
});

app.use(express.static(__dirname, {
  dotfiles: "deny",
  index: false,
  maxAge: process.env.NODE_ENV === "production" ? "1d" : 0,
}));

/* ══════════════════════════════════════════════════════════
   API ROUTES
══════════════════════════════════════════════════════════ */
app.use("/api/auth", (req, res, next) => {
  if (!AUTH_BACKEND_READY) {
    return res.status(503).json({
      success: false,
      code: "AUTH_NOT_CONFIGURED",
      message: "Authentication is temporarily unavailable because the server environment is not configured.",
    });
  }
  next();
}, authRoutes);
app.use("/api/contact", contactRoutes);

/* ── Health check ── */
app.get("/api/health", (req, res) => {
  const mongoose = require("mongoose");
  res.json({
    success:    true,
    status:     mongoose.connection.readyState === 1 ? "ok" : "degraded",
    timestamp:  new Date().toISOString(),
    env:        process.env.NODE_ENV || "development",
    db:         mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    uptime:     `${Math.round(process.uptime())}s`,
    requestId:  req.id,
  });
});

/* Serve the intended landing page at the domain root. */
app.get("/", (req, res) => res.redirect(302, "/welcome.html"));

/* Unknown routes must return a real 404, not silently show the welcome page. */
app.get("*", (req, res) => {
  res.status(404).type("text/plain").send("Page not found");
});

/* ══════════════════════════════════════════════════════════
   CENTRAL ERROR HANDLER  (must be last)
══════════════════════════════════════════════════════════ */
app.use(errorHandler);

/* ══════════════════════════════════════════════════════════
   START
══════════════════════════════════════════════════════════ */
const PORT = parseInt(process.env.PORT, 10) || 5000;

async function startServer() {
  if (process.env.MONGO_URI) {
    await connectDB();
  } else {
    logger.warn("MONGO_URI is missing; database-backed routes will remain unavailable");
  }

  const server = app.listen(PORT, () => {
    logger.info(`🚀 NeViS server v3.0 running on port ${PORT}`);
    logger.info(`   ENV: ${process.env.NODE_ENV || "development"}`);
  });

  async function shutdown(signal) {
    logger.info(`${signal} received — shutting down gracefully`);
    server.close(async () => {
      if (process.env.MONGO_URI) await disconnectDB();
      logger.info("Server closed. Goodbye!");
      process.exit(0);
    });
    setTimeout(() => {
      logger.error("Forced exit after 10s timeout");
      process.exit(1);
    }, 10_000).unref();
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch((err) => {
  logger.error("Server startup failed", { error: err.message, stack: err.stack });
  process.exit(1);
});
