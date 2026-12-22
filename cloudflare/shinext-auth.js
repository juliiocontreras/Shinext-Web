// Shinext Auth: acceso propio en Cloudflare (migración fuera de Firebase,
// fase 1, 2026-12-15). Reemplaza Firebase Authentication para el Portal
// del prestador y el CRM: correo/contraseña (PBKDF2-HMAC-SHA256, 100k
// iteraciones — límite práctico de Workers, mismo criterio que Kamikaze),
// JWT HS256 corto (30 min) + refresh token rotativo hasheado en D1
// (revocable, con detección de reuso), recuperación y bienvenida por
// correo (Resend) con token de un solo uso hasheado.
//
// Roles y permisos equivalentes a los de Firebase (functions/src/auth):
// 7 roles, 13 permisos, overrides grant/revoke por cuenta. Director
// siempre puede todo (se resuelve la inconsistencia reglas/Functions a
// favor de una sola implementación: esta).
//
// Secretos del Worker (nunca en código):
//   AUTH_JWT_SECRET   firma de JWT; el MISMO valor va en shinext-admin y
//                     shinext-provider para verificar.
//   RESEND_API_KEY    envío de correos de fijar/restablecer contraseña.
//   BREVO_API_KEY     si existe, el correo sale por Brevo (remitente
//                     @shinext.site, decisión de Julio 2026-12-22);
//                     prioridad Brevo > Sender > Resend.
//   SENDER_API_KEY    respaldo; cuenta suspendida 2026-12-15.
//   BOOTSTRAP_SECRET  solo para crear la primera cuenta director; el
//                     endpoint muere en cuanto existe una cuenta.
// Variables:
//   MAIL_FROM         remitente, p. ej. "Shinext <no-reply@tapmarketing.site>"
//                     (shinext.site aún no está verificado en Resend).
//   SITE_URL          base para enlaces, por defecto https://shinext.site
//   RESEND_API_BASE   por defecto https://api.resend.com (pruebas locales
//                     apuntan a un mock; en producción no se define).
//   BREVO_API_BASE / SENDER_API_BASE  igual, para pruebas locales.
// Acceso con Google (sin Firebase, 2026-12-15). Ruta principal: Google
// Identity Services (GIS) en el navegador entrega el ID token directo a
// POST /auth/google/idtoken; NO necesita secreto, solo el client ID
// público y el origen JS autorizado en Google Cloud Console
// (https://shinext.site y https://www.shinext.site). El nonce de un
// solo uso (GET /auth/google/nonce, 10 min, hasheado en D1) ata el ID
// token a este intento y evita replay.
//   GOOGLE_CLIENT_ID      variable pública; sin ella el botón no se muestra.
//   GOOGLE_CLIENT_SECRET  secreto SOLO del flujo OAuth code+PKCE de
//                         respaldo (start/callback/exchange); sin él esa
//                         ruta responde claro y GIS + correo siguen vivos.
//   Redirect URI registrada en Google Cloud Console (respaldo OAuth):
//     https://shinext-auth.juliiocontreras.workers.dev/auth/google/callback
//   GOOGLE_AUTH_URL / GOOGLE_TOKEN_URL / GOOGLE_JWKS_URL solo para
//   pruebas locales con mock; en producción no se definen.
//
// Esquema D1: cloudflare/schema-auth.sql (aplicado 2026-12-15) +
// cloudflare/schema-google.sql (índice google_sub y tokens efímeros).

const ALLOWED_ORIGINS = new Set([
  "https://shinext.site",
  "https://www.shinext.site",
  "https://shinext.pages.dev",
  "http://localhost:5000",
  "http://127.0.0.1:5000",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

const ROLES = [
  "director",
  "recruitment",
  "operations",
  "accounting",
  "purchasing",
  "sales",
  "worker",
];

const PERMISSIONS = [
  "manage_users",
  "manage_roles",
  "view_audit",
  "review_applications",
  "approve_applications",
  "view_workers",
  "manage_services",
  "view_financial_summary",
  "manage_payments",
  "manage_supplies",
  "manage_inventory",
  "manage_sales",
  "manage_content",
];

const ROLE_PERMISSIONS = {
  director: new Set(PERMISSIONS),
  recruitment: new Set(["review_applications", "approve_applications", "view_workers"]),
  operations: new Set(["view_workers", "manage_services"]),
  accounting: new Set(["view_financial_summary", "manage_payments"]),
  purchasing: new Set(["manage_supplies", "manage_inventory"]),
  sales: new Set(["manage_sales"]),
  worker: new Set(),
};

const PBKDF2_ITERATIONS = 100000;
const ACCESS_TTL_SECONDS = 30 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const WELCOME_TTL_MS = 72 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 8;

function cors(request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "https://shinext.site",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Bootstrap-Secret",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
    "Vary": "Origin",
  };
}
function json(request, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: cors(request) });
}
function clean(value, max = 200) {
  return String(value ?? "").trim().slice(0, max);
}
function normalizeEmail(value) {
  return clean(value, 254).toLowerCase();
}
function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
function nowIso() {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Codificación y criptografía (WebCrypto, sin dependencias).
// ---------------------------------------------------------------------------

function b64urlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(input) {
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
function randomToken(bytes = 32) {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}
async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64urlEncode(salt)}$${b64urlEncode(new Uint8Array(bits))}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1) return false;
  const salt = b64urlDecode(parts[2]);
  const expected = b64urlDecode(parts[3]);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    expected.length * 8,
  );
  const actual = new Uint8Array(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

// Hash señuelo para igualar tiempos cuando el correo no existe: el login
// tarda lo mismo exista o no la cuenta (no se revela qué correos existen).
const DUMMY_HASH =
  "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

async function signJwt(env, account) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64urlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        iss: "shinext-auth",
        sub: account.id,
        email: account.email,
        name: account.display_name || "",
        role: account.role,
        iat: now,
        exp: now + ACCESS_TTL_SECONDS,
      }),
    ),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.AUTH_JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${b64urlEncode(new Uint8Array(signature))}`;
}

/** Verifica el JWT propio. Lanza "unauthenticated" o "legacy_session". */
async function verifyJwt(env, request) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) throw new Error("unauthenticated");
  const parts = auth.slice(7).split(".");
  if (parts.length !== 3) throw new Error("unauthenticated");
  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch {
    throw new Error("unauthenticated");
  }
  // Token de la época Firebase (RS256): sesión anterior, mensaje claro.
  if (header.alg === "RS256") throw new Error("legacy_session");
  if (header.alg !== "HS256") throw new Error("unauthenticated");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.AUTH_JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  const now = Math.floor(Date.now() / 1000);
  if (!valid || payload.iss !== "shinext-auth" || !payload.sub || payload.exp <= now) {
    throw new Error("unauthenticated");
  }
  return payload;
}

/**
 * Sesión válida = JWT propio + cuenta existente y activa en D1. El rol
 * autoritativo es el de la base (un cambio de rol o una baja aplican de
 * inmediato, sin esperar a que expire el JWT).
 */
async function requireAccount(env, request) {
  const payload = await verifyJwt(env, request);
  const account = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE id=?",
  )
    .bind(payload.sub)
    .first();
  if (!account || account.active !== 1) throw new Error("unauthenticated");
  return account;
}

async function effectivePermissions(env, account) {
  if (account.role === "director") return [...PERMISSIONS];
  const rows = await env.DB.prepare(
    "SELECT permission,kind FROM permission_overrides WHERE account_id=?",
  )
    .bind(account.id)
    .all();
  const granted = new Set(ROLE_PERMISSIONS[account.role] || []);
  for (const row of rows.results || []) {
    if (row.kind === "grant") granted.add(row.permission);
    if (row.kind === "revoke") granted.delete(row.permission);
  }
  return PERMISSIONS.filter((permission) => granted.has(permission));
}

async function publicAccount(env, account) {
  const rows = await env.DB.prepare(
    "SELECT permission,kind FROM permission_overrides WHERE account_id=?",
  )
    .bind(account.id)
    .all();
  const grants = [];
  const revokes = [];
  for (const row of rows.results || []) {
    if (row.kind === "grant") grants.push(row.permission);
    if (row.kind === "revoke") revokes.push(row.permission);
  }
  return {
    id: account.id,
    email: account.email,
    role: account.role,
    displayName: account.display_name || "",
    active: account.active === 1,
    permissions: await effectivePermissions(env, account),
    permissionGrants: grants,
    permissionRevokes: revokes,
  };
}

async function audit(env, action, actor, targetType, targetId, metadata) {
  try {
    await env.DB.prepare(
      "INSERT INTO audit_log(id,action,actor_id,actor_role,target_type,target_id,metadata,created_at) VALUES(?,?,?,?,?,?,?,?)",
    )
      .bind(
        crypto.randomUUID(),
        action,
        actor?.id ?? null,
        actor?.role ?? null,
        targetType ?? null,
        targetId ?? null,
        metadata ? JSON.stringify(metadata) : null,
        nowIso(),
      )
      .run();
  } catch {
    // La auditoría nunca debe tumbar la operación principal.
  }
}

// ---------------------------------------------------------------------------
// Rate-limit por ventana fija en D1 (login y recuperación).
// ---------------------------------------------------------------------------

async function attemptCount(env, key, windowMs) {
  const row = await env.DB.prepare("SELECT window_start,count FROM auth_attempts WHERE key=?")
    .bind(key)
    .first();
  if (!row) return 0;
  if (Date.now() - Date.parse(row.window_start) > windowMs) return 0;
  return Number(row.count || 0);
}

async function recordAttempt(env, key, windowMs) {
  const row = await env.DB.prepare("SELECT window_start,count FROM auth_attempts WHERE key=?")
    .bind(key)
    .first();
  if (!row || Date.now() - Date.parse(row.window_start) > windowMs) {
    await env.DB.prepare(
      "INSERT INTO auth_attempts(key,window_start,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start,count=1",
    )
      .bind(key, nowIso())
      .run();
    return 1;
  }
  const next = Number(row.count || 0) + 1;
  await env.DB.prepare("UPDATE auth_attempts SET count=? WHERE key=?").bind(next, key).run();
  return next;
}

async function clearAttempts(env, key) {
  await env.DB.prepare("DELETE FROM auth_attempts WHERE key=?").bind(key).run();
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

// ---------------------------------------------------------------------------
// Sesiones (refresh rotativo) y tokens de contraseña.
// ---------------------------------------------------------------------------

async function issueSession(env, account) {
  const refreshToken = randomToken(32);
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO refresh_tokens(id,account_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)",
  )
    .bind(
      id,
      account.id,
      await sha256Hex(refreshToken),
      new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
      nowIso(),
    )
    .run();
  return {
    accessToken: await signJwt(env, account),
    refreshToken,
    expiresIn: ACCESS_TTL_SECONDS,
  };
}

async function revokeAllSessions(env, accountId) {
  await env.DB.prepare(
    "UPDATE refresh_tokens SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL",
  )
    .bind(nowIso(), accountId)
    .run();
}

async function createPasswordToken(env, accountId, purpose) {
  const token = randomToken(32);
  const ttl = purpose === "welcome" ? WELCOME_TTL_MS : RESET_TTL_MS;
  // Un enlace nuevo invalida los anteriores sin usar de la misma cuenta.
  await env.DB.prepare(
    "UPDATE password_reset_tokens SET used_at=? WHERE account_id=? AND used_at IS NULL",
  )
    .bind(nowIso(), accountId)
    .run();
  await env.DB.prepare(
    "INSERT INTO password_reset_tokens(id,account_id,token_hash,purpose,expires_at,created_at) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      crypto.randomUUID(),
      accountId,
      await sha256Hex(token),
      purpose,
      new Date(Date.now() + ttl).toISOString(),
      nowIso(),
    )
    .run();
  return token;
}

// ---------------------------------------------------------------------------
// Correo transaccional (Brevo > Sender > Resend según llaves presentes).
// Si falta la llave o el proveedor falla, se registra en
// auditoría y la respuesta al usuario sigue siendo genérica.
// ---------------------------------------------------------------------------

async function sendPasswordEmail(env, account, token, purpose) {
  const siteUrl = clean(env.SITE_URL, 200) || "https://shinext.site";
  const link = `${siteUrl}/restablecer/?token=${encodeURIComponent(token)}`;
  const welcome = purpose === "welcome";
  const subject = welcome
    ? "Tu cuenta de Shinext está lista: fija tu contraseña"
    : "Restablece tu contraseña de Shinext";
  const intro = welcome
    ? "Ya tienes cuenta en Shinext. Fija tu contraseña para entrar:"
    : "Pediste restablecer tu contraseña de Shinext. Elige una nueva aquí:";
  const validity = welcome
    ? "El enlace vence en 72 horas y solo puede usarse una vez."
    : "El enlace vence en 1 hora y solo puede usarse una vez.";
  const text = [
    intro,
    "",
    link,
    "",
    validity,
    "Si no reconoces este correo, ignóralo: tu cuenta sigue igual.",
    "",
    "Shinext · Limpieza profesional en Saltillo",
  ].join("\n");
  const html = `<p>${intro}</p><p><a href="${link}">Fijar mi contraseña</a></p><p>${validity}</p><p>Si no reconoces este correo, ignóralo: tu cuenta sigue igual.</p><p>Shinext · Limpieza profesional en Saltillo</p>`;

  const from = clean(env.MAIL_FROM, 200) || "Shinext <no-reply@tapmarketing.site>";
  // Proveedor de correo, prioridad Brevo > Sender > Resend: Brevo es la
  // vía elegida por Julio (2026-12-22) para remitente @shinext.site;
  // Sender quedó suspendido (2026-12-15) y Resend es el respaldo actual.
  // Sin BREVO_API_KEY nada cambia: sigue saliendo por Resend.
  const useBrevo = Boolean(env.BREVO_API_KEY);
  const useSender = !useBrevo && Boolean(env.SENDER_API_KEY);
  if (!useBrevo && !useSender && !env.RESEND_API_KEY) {
    await audit(env, "auth.email_skipped", null, "account", account.id, {
      reason: "missing_mail_key",
      purpose,
    });
    return false;
  }
  try {
    let response;
    if (useBrevo) {
      const match = from.match(/^(.*?)\s*<([^>]+)>$/);
      const brevoBase = clean(env.BREVO_API_BASE, 200) || "https://api.brevo.com";
      response = await fetch(`${brevoBase}/v3/smtp/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          accept: "application/json",
          "api-key": env.BREVO_API_KEY,
        },
        body: JSON.stringify({
          sender: match ? { name: match[1], email: match[2] } : { email: from },
          to: [{ email: account.email }],
          subject,
          textContent: text,
          htmlContent: html,
        }),
      });
    } else if (useSender) {
      const match = from.match(/^(.*?)\s*<([^>]+)>$/);
      const senderBase = clean(env.SENDER_API_BASE, 200) || "https://api.sender.net";
      response = await fetch(`${senderBase}/v2/message/send`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.SENDER_API_KEY}`,
        },
        body: JSON.stringify({
          from: match ? { name: match[1], email: match[2] } : { email: from },
          to: { email: account.email },
          subject,
          text,
          html,
        }),
      });
    } else {
      const base = clean(env.RESEND_API_BASE, 200) || "https://api.resend.com";
      response = await fetch(`${base}/emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
        },
        body: JSON.stringify({ from, to: account.email, subject, text, html }),
      });
    }
    if (!response.ok) {
      await audit(env, "auth.email_failed", null, "account", account.id, {
        status: response.status,
        purpose,
      });
      return false;
    }
    return true;
  } catch {
    await audit(env, "auth.email_failed", null, "account", account.id, { purpose });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Endpoints.
// ---------------------------------------------------------------------------

async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

async function login(request, env) {
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const password = String(body.password ?? "");
  const ip = clientIp(request);
  const emailKey = `login:email:${email}`;
  const ipKey = `login:ip:${ip}`;
  const windowMs = 15 * 60 * 1000;
  if (
    (await attemptCount(env, emailKey, windowMs)) >= 10 ||
    (await attemptCount(env, ipKey, windowMs)) >= 30
  ) {
    return json(request, { error: "Demasiados intentos. Espera unos minutos y vuelve a intentar." }, 429);
  }

  const account = isEmail(email)
    ? await env.DB.prepare(
        "SELECT id,email,password_hash,role,display_name,active FROM accounts WHERE email=?",
      )
        .bind(email)
        .first()
    : null;
  // Siempre se verifica un hash (real o señuelo) para no filtrar existencia.
  const passwordOk = await verifyPassword(password, account?.password_hash || DUMMY_HASH);
  if (!account || account.active !== 1 || !passwordOk) {
    await recordAttempt(env, emailKey, windowMs);
    await recordAttempt(env, ipKey, windowMs);
    return json(request, { error: "Correo o contraseña incorrectos." }, 401);
  }

  await clearAttempts(env, emailKey);
  await env.DB.prepare("UPDATE accounts SET last_login_at=? WHERE id=?")
    .bind(nowIso(), account.id)
    .run();
  const session = await issueSession(env, account);
  return json(request, { ...session, account: await publicAccount(env, account) });
}

async function refresh(request, env) {
  const body = await readBody(request);
  const token = clean(body.refreshToken, 200);
  if (!token) return json(request, { error: "Inicia sesión." }, 401);
  const row = await env.DB.prepare(
    "SELECT id,account_id,expires_at,revoked_at FROM refresh_tokens WHERE token_hash=?",
  )
    .bind(await sha256Hex(token))
    .first();
  if (!row) return json(request, { error: "Inicia sesión." }, 401);
  if (row.revoked_at) {
    // Reuso de un refresh ya rotado/revocado: posible robo, se cierran
    // todas las sesiones de la cuenta.
    await revokeAllSessions(env, row.account_id);
    await audit(env, "auth.refresh_reuse", { id: row.account_id }, "account", row.account_id, null);
    return json(request, { error: "Tu sesión se cerró por seguridad. Inicia sesión de nuevo." }, 401);
  }
  if (Date.parse(row.expires_at) <= Date.now()) {
    return json(request, { error: "Inicia sesión." }, 401);
  }
  const account = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE id=?",
  )
    .bind(row.account_id)
    .first();
  if (!account || account.active !== 1) {
    return json(request, { error: "Inicia sesión." }, 401);
  }
  const session = await issueSession(env, account);
  await env.DB.prepare("UPDATE refresh_tokens SET revoked_at=?,replaced_by=? WHERE id=?")
    .bind(nowIso(), await sha256Hex(session.refreshToken), row.id)
    .run();
  return json(request, { ...session, account: await publicAccount(env, account) });
}

async function logout(request, env) {
  const body = await readBody(request);
  const token = clean(body.refreshToken, 200);
  if (token) {
    await env.DB.prepare(
      "UPDATE refresh_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
    )
      .bind(nowIso(), await sha256Hex(token))
      .run();
  }
  return json(request, { ok: true });
}

async function forgot(request, env) {
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const ip = clientIp(request);
  const windowMs = 60 * 60 * 1000;
  const generic = {
    ok: true,
    message:
      "Si el correo tiene cuenta en Shinext, te enviamos un enlace para restablecer tu contraseña. Revisa tu bandeja y spam.",
  };
  const limited =
    (await attemptCount(env, `forgot:email:${email}`, windowMs)) >= 5 ||
    (await attemptCount(env, `forgot:ip:${ip}`, windowMs)) >= 20;
  await recordAttempt(env, `forgot:email:${email}`, windowMs);
  await recordAttempt(env, `forgot:ip:${ip}`, windowMs);
  if (limited || !isEmail(email)) return json(request, generic);

  const account = await env.DB.prepare("SELECT id,email,display_name,active FROM accounts WHERE email=?")
    .bind(email)
    .first();
  if (account && account.active === 1) {
    const token = await createPasswordToken(env, account.id, "reset");
    await sendPasswordEmail(env, account, token, "reset");
    await audit(env, "auth.password_reset_requested", null, "account", account.id, null);
  }
  return json(request, generic);
}

async function resetPassword(request, env) {
  const body = await readBody(request);
  const token = clean(body.token, 200);
  const password = String(body.password ?? "");
  if (password.length < MIN_PASSWORD_LENGTH) {
    return json(
      request,
      { error: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres.` },
      400,
    );
  }
  if (!token) return json(request, { error: "El enlace no es válido. Pide uno nuevo." }, 400);
  const row = await env.DB.prepare(
    "SELECT id,account_id,purpose,expires_at,used_at FROM password_reset_tokens WHERE token_hash=?",
  )
    .bind(await sha256Hex(token))
    .first();
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
    return json(request, { error: "El enlace venció o ya se usó. Pide uno nuevo." }, 400);
  }
  const account = await env.DB.prepare("SELECT id,email,role,display_name,active FROM accounts WHERE id=?")
    .bind(row.account_id)
    .first();
  if (!account || account.active !== 1) {
    return json(request, { error: "El enlace no es válido. Pide uno nuevo." }, 400);
  }
  await env.DB.prepare("UPDATE password_reset_tokens SET used_at=? WHERE id=?")
    .bind(nowIso(), row.id)
    .run();
  await env.DB.prepare("UPDATE accounts SET password_hash=?,updated_at=? WHERE id=?")
    .bind(await hashPassword(password), nowIso(), account.id)
    .run();
  await revokeAllSessions(env, account.id);
  await clearAttempts(env, `login:email:${account.email}`);
  await audit(env, "auth.password_set", account, "account", account.id, { purpose: row.purpose });
  return json(request, { ok: true, role: account.role });
}

async function me(request, env) {
  const account = await requireAccount(env, request);
  return json(request, { account: await publicAccount(env, account) });
}

// Primera cuenta director. Muere en cuanto existe cualquier cuenta; el
// secreto solo sirve para ese único momento y la contraseña la fija
// Julio con el enlace que llega a su correo (nunca viaja en claro).
async function bootstrap(request, env) {
  const secret = request.headers.get("X-Bootstrap-Secret") || "";
  if (!env.BOOTSTRAP_SECRET || !timingSafeEqual(secret, env.BOOTSTRAP_SECRET)) {
    return json(request, { error: "No autorizado." }, 403);
  }
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM accounts").first();
  if (Number(count?.n || 0) > 0) {
    return json(request, { error: "La cuenta inicial ya existe." }, 409);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  if (!isEmail(email)) return json(request, { error: "Escribe un correo válido." }, 400);
  const account = {
    id: crypto.randomUUID(),
    email,
    role: "director",
    display_name: clean(body.displayName, 120),
    active: 1,
  };
  await env.DB.prepare(
    "INSERT INTO accounts(id,email,password_hash,role,display_name,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)",
  )
    .bind(
      account.id,
      account.email,
      await hashPassword(randomToken(32)),
      account.role,
      account.display_name,
      nowIso(),
      nowIso(),
    )
    .run();
  const token = await createPasswordToken(env, account.id, "welcome");
  const emailSent = await sendPasswordEmail(env, account, token, "welcome");
  await audit(env, "auth.bootstrap_director", account, "account", account.id, { emailSent });
  return json(request, { ok: true, account: await publicAccount(env, account), emailSent }, 201);
}

async function requirePermission(env, request, permission) {
  const account = await requireAccount(env, request);
  const permissions = await effectivePermissions(env, account);
  if (!permissions.includes(permission)) throw new Error("forbidden");
  return account;
}

function validOverrides(value) {
  if (!Array.isArray(value)) return null;
  const list = [...new Set(value.map((item) => clean(item, 60)))];
  return list.every((item) => PERMISSIONS.includes(item)) ? list : null;
}

async function setOverrides(env, accountId, grants, revokes) {
  await env.DB.prepare("DELETE FROM permission_overrides WHERE account_id=?").bind(accountId).run();
  for (const permission of grants) {
    await env.DB.prepare(
      "INSERT INTO permission_overrides(account_id,permission,kind) VALUES(?,?,'grant')",
    )
      .bind(accountId, permission)
      .run();
  }
  for (const permission of revokes) {
    if (grants.includes(permission)) continue;
    await env.DB.prepare(
      "INSERT INTO permission_overrides(account_id,permission,kind) VALUES(?,?,'revoke')",
    )
      .bind(accountId, permission)
      .run();
  }
}

async function createAccount(request, env) {
  const actor = await requirePermission(env, request, "manage_users");
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const role = clean(body.role, 40);
  if (!isEmail(email)) return json(request, { error: "Escribe un correo válido." }, 400);
  if (!ROLES.includes(role)) return json(request, { error: "Elige un rol válido." }, 400);
  if (role !== "worker" && role !== actor.role) {
    const actorPermissions = await effectivePermissions(env, actor);
    if (!actorPermissions.includes("manage_roles")) throw new Error("forbidden");
  }
  const existing = await env.DB.prepare("SELECT id FROM accounts WHERE email=?").bind(email).first();
  if (existing) return json(request, { error: "Ya existe una cuenta con ese correo." }, 409);
  const grants = body.permissionGrants === undefined ? [] : validOverrides(body.permissionGrants);
  const revokes = body.permissionRevokes === undefined ? [] : validOverrides(body.permissionRevokes);
  if (!grants || !revokes) return json(request, { error: "Permisos inválidos." }, 400);

  const account = {
    id: crypto.randomUUID(),
    email,
    role,
    display_name: clean(body.displayName, 120),
    active: 1,
  };
  await env.DB.prepare(
    "INSERT INTO accounts(id,email,password_hash,role,display_name,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)",
  )
    .bind(
      account.id,
      account.email,
      await hashPassword(randomToken(32)),
      account.role,
      account.display_name,
      nowIso(),
      nowIso(),
    )
    .run();
  if (grants.length || revokes.length) await setOverrides(env, account.id, grants, revokes);
  const token = await createPasswordToken(env, account.id, "welcome");
  const emailSent = await sendPasswordEmail(env, account, token, "welcome");
  await audit(env, "auth.account_created", actor, "account", account.id, { role, emailSent });
  return json(request, { account: await publicAccount(env, account), emailSent }, 201);
}

async function listAccounts(request, env) {
  await requirePermission(env, request, "manage_users");
  const rows = await env.DB.prepare(
    "SELECT id,email,role,display_name,active,created_at,last_login_at FROM accounts ORDER BY created_at ASC",
  ).all();
  const accounts = [];
  for (const row of rows.results || []) {
    accounts.push({
      ...(await publicAccount(env, row)),
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at,
    });
  }
  return json(request, { accounts });
}

async function updateAccount(request, env, accountId) {
  const actor = await requirePermission(env, request, "manage_users");
  const target = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE id=?",
  )
    .bind(accountId)
    .first();
  if (!target) return json(request, { error: "Cuenta no encontrada." }, 404);
  const body = await readBody(request);

  if (body.role !== undefined) {
    const role = clean(body.role, 40);
    if (!ROLES.includes(role)) return json(request, { error: "Elige un rol válido." }, 400);
    const actorPermissions = await effectivePermissions(env, actor);
    if (!actorPermissions.includes("manage_roles")) throw new Error("forbidden");
    if (target.id === actor.id && role !== "director") {
      return json(request, { error: "No puedes quitarte el rol de dirección." }, 400);
    }
    target.role = role;
  }
  if (body.displayName !== undefined) target.display_name = clean(body.displayName, 120);
  if (body.active !== undefined) {
    const active = body.active === true ? 1 : 0;
    if (target.id === actor.id && active === 0) {
      return json(request, { error: "No puedes desactivar tu propia cuenta." }, 400);
    }
    target.active = active;
  }
  const grants = body.permissionGrants === undefined ? undefined : validOverrides(body.permissionGrants);
  const revokes =
    body.permissionRevokes === undefined ? undefined : validOverrides(body.permissionRevokes);
  if (grants === null || revokes === null) {
    return json(request, { error: "Permisos inválidos." }, 400);
  }

  await env.DB.prepare(
    "UPDATE accounts SET role=?,display_name=?,active=?,updated_at=? WHERE id=?",
  )
    .bind(target.role, target.display_name, target.active, nowIso(), target.id)
    .run();
  if (grants !== undefined || revokes !== undefined) {
    const current = await publicAccount(env, target);
    await setOverrides(
      env,
      target.id,
      grants ?? current.permissionGrants,
      revokes ?? current.permissionRevokes,
    );
  }
  if (target.active === 0) await revokeAllSessions(env, target.id);
  await audit(env, "auth.account_updated", actor, "account", target.id, {
    role: target.role,
    active: target.active === 1,
  });
  return json(request, { account: await publicAccount(env, target) });
}

// Alta interna de cuenta worker para Aprobar (fase 3): la llama
// shinext-admin servidor a servidor con el secreto compartido
// AUTH_JWT_SECRET en X-Internal-Secret. Crea la cuenta con contraseña
// aleatoria desconocida y manda el correo de bienvenida para fijarla.
// Si el correo ya es de un prestador, devuelve esa cuenta sin duplicar
// ni reenviar correo; si es de personal, rechaza con mensaje claro.
async function internalWorkerAccount(request, env) {
  const provided = request.headers.get("X-Internal-Secret") || "";
  if (!env.AUTH_JWT_SECRET || !timingSafeEqual(provided, env.AUTH_JWT_SECRET)) {
    throw new Error("unauthenticated");
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  if (!isEmail(email)) return json(request, { error: "Escribe un correo válido." }, 400);
  const existing = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE email=?",
  )
    .bind(email)
    .first();
  if (existing) {
    if (existing.role !== "worker") {
      return json(
        request,
        { error: "Ese correo ya pertenece a una cuenta de personal de Shinext." },
        409,
      );
    }
    if (existing.active !== 1) {
      return json(request, { error: "La cuenta de ese correo está desactivada." }, 409);
    }
    return json(request, { ok: true, accountId: existing.id, existing: true, emailSent: false });
  }
  const account = {
    id: crypto.randomUUID(),
    email,
    role: "worker",
    display_name: clean(body.displayName, 120),
    active: 1,
  };
  await env.DB.prepare(
    "INSERT INTO accounts(id,email,password_hash,role,display_name,active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)",
  )
    .bind(
      account.id,
      account.email,
      await hashPassword(randomToken(32)),
      account.role,
      account.display_name,
      nowIso(),
      nowIso(),
    )
    .run();
  const token = await createPasswordToken(env, account.id, "welcome");
  const emailSent = await sendPasswordEmail(env, account, token, "welcome");
  await audit(env, "auth.worker_account_created", null, "account", account.id, { emailSent });
  return json(request, { ok: true, accountId: account.id, existing: false, emailSent }, 201);
}

async function sendResetLink(request, env, accountId) {
  const actor = await requirePermission(env, request, "manage_users");
  const target = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE id=?",
  )
    .bind(accountId)
    .first();
  if (!target) return json(request, { error: "Cuenta no encontrada." }, 404);
  if (target.active !== 1) return json(request, { error: "La cuenta está desactivada." }, 400);
  const token = await createPasswordToken(env, target.id, "welcome");
  const emailSent = await sendPasswordEmail(env, target, token, "welcome");
  await audit(env, "auth.reset_link_sent", actor, "account", target.id, { emailSent });
  return json(request, { ok: true, emailSent });
}

// ---------------------------------------------------------------------------
// Acceso con Google (sin Firebase). Dos rutas, misma resolución de cuenta:
//
// 1. GIS (principal, sin secreto): el botón oficial de Google en el
//    login entrega el ID token al navegador, que lo manda a
//    POST /auth/google/idtoken junto con un nonce de un solo uso que
//    este Worker emitió (GET /auth/google/nonce). Se verifica firma
//    RS256/JWKS, aud/iss/exp y que payload.nonce sea ese nonce; el
//    nonce se marca usado ANTES de procesar (replay imposible) y la
//    sesión propia se entrega en la misma respuesta JSON.
// 2. OAuth code+PKCE (respaldo, exige GOOGLE_CLIENT_SECRET): start ->
//    callback en workers.dev -> código de un solo uso (2 min, hasheado
//    en D1) que el frontend canjea en POST /auth/google/exchange; los
//    tokens propios nunca viajan en la URL y los errores vuelven como
//    código (?google_error=...), nunca texto libre.
//
// Google solo prueba identidad; la cuenta debe existir ya en Shinext
// (prestadores nacen de Reclutamiento, personal lo crea el director):
// un correo de Google sin cuenta NO crea cuenta sola. La primera vez se
// vincula google_sub para que un cambio de correo en Google no rompa el
// acceso. La sesión entregada es la propia (JWT + refresh rotativo).
// ---------------------------------------------------------------------------

const GOOGLE_RETURN_PATHS = {
  "/portal/": { login: "/portal/login", surface: "portal" },
  "/crm/": { login: "/crm/login.html", surface: "crm" },
};
const GOOGLE_STATE_TTL_MS = 10 * 60 * 1000;
const GOOGLE_CODE_TTL_MS = 2 * 60 * 1000;

function googleClientId(env) {
  return clean(env.GOOGLE_CLIENT_ID, 200);
}

/** Flujo OAuth de respaldo: exige ID + secreto. GIS solo exige el ID. */
function googleConfigured(env) {
  return Boolean(googleClientId(env) && clean(env.GOOGLE_CLIENT_SECRET, 500));
}

// Mismos textos en español que GOOGLE_ERROR_MESSAGES del frontend
// (src/lib/auth-client.ts): la ruta GIS responde JSON {error, code}.
const GOOGLE_ERROR_MESSAGES = {
  no_account:
    "Ese correo aún no tiene cuenta en Shinext. Si quieres trabajar con nosotros, envía tu solicitud; el acceso se habilita cuando Reclutamiento aprueba tu expediente.",
  inactive: "Tu cuenta está desactivada. Contacta a Shinext para revisarla.",
  sub_conflict:
    "Esa cuenta de Google ya está vinculada a otra cuenta de Shinext. Entra con tu correo y contraseña o contacta a Shinext.",
  unverified_email:
    "Tu correo de Google no está verificado. Verifícalo en Google o entra con tu contraseña.",
  wrong_surface:
    "Esta cuenta no tiene acceso a esta sección. Revisa que entraste por el acceso correcto.",
  not_configured: "El acceso con Google aún no está disponible. Entra con tu correo y contraseña.",
  rate_limited: "Demasiados intentos. Espera unos minutos y vuelve a intentar.",
  failed: "No pudimos completar el acceso con Google. Intenta de nuevo o entra con tu contraseña.",
};

const GOOGLE_ERROR_STATUS = {
  no_account: 403,
  inactive: 403,
  sub_conflict: 409,
  unverified_email: 403,
  wrong_surface: 403,
  not_configured: 503,
  rate_limited: 429,
  failed: 401,
};

function googleJsonError(request, code) {
  return json(
    request,
    { error: GOOGLE_ERROR_MESSAGES[code] || GOOGLE_ERROR_MESSAGES.failed, code },
    GOOGLE_ERROR_STATUS[code] || 401,
  );
}

function siteUrl(env) {
  return (clean(env.SITE_URL, 200) || "https://shinext.site").replace(/\/$/, "");
}

function googleRedirectUri(request) {
  return `${new URL(request.url).origin}/auth/google/callback`;
}

function redirectTo(location) {
  return new Response(null, { status: 302, headers: { Location: location } });
}

function googleErrorRedirect(env, returnPath, code) {
  const login = GOOGLE_RETURN_PATHS[returnPath]?.login || "/portal/login";
  return redirectTo(`${siteUrl(env)}${login}?google_error=${encodeURIComponent(code)}`);
}

async function capabilities(request, env) {
  // GIS no necesita secreto: basta el client ID público. Sin ID, el
  // frontend no muestra el botón (nunca un botón muerto).
  const clientId = googleClientId(env);
  return json(request, { google: Boolean(clientId), clientId: clientId || null });
}

/**
 * Nonce de un solo uso para GIS. Reusa google_auth_tokens kind='state'
 * (sin migración): token_hash = sha256(nonce), code_verifier NULL,
 * return_path ata la superficie, vence en 10 minutos.
 */
async function googleNonce(request, env, url) {
  const requested = url.searchParams.get("return");
  if (requested && !GOOGLE_RETURN_PATHS[requested]) {
    return json(request, { error: GOOGLE_ERROR_MESSAGES.failed, code: "failed" }, 400);
  }
  const returnPath = requested || "/portal/";
  const clientId = googleClientId(env);
  if (!clientId) return googleJsonError(request, "not_configured");
  const ip = clientIp(request);
  const windowMs = 15 * 60 * 1000;
  if ((await attemptCount(env, `google:nonce:${ip}`, windowMs)) >= 20) {
    return googleJsonError(request, "rate_limited");
  }
  await recordAttempt(env, `google:nonce:${ip}`, windowMs);

  const nonce = randomToken(32);
  await env.DB.prepare(
    "INSERT INTO google_auth_tokens(id,kind,token_hash,code_verifier,return_path,expires_at,created_at) VALUES(?,'state',?,NULL,?,?,?)",
  )
    .bind(
      crypto.randomUUID(),
      await sha256Hex(nonce),
      returnPath,
      new Date(Date.now() + GOOGLE_STATE_TTL_MS).toISOString(),
      nowIso(),
    )
    .run();
  return json(request, { nonce, clientId });
}

async function googleStart(request, env, url) {
  const returnPath = GOOGLE_RETURN_PATHS[url.searchParams.get("return")]
    ? url.searchParams.get("return")
    : "/portal/";
  if (!googleConfigured(env)) return googleErrorRedirect(env, returnPath, "not_configured");
  const ip = clientIp(request);
  const windowMs = 15 * 60 * 1000;
  if ((await attemptCount(env, `google:start:${ip}`, windowMs)) >= 20) {
    return googleErrorRedirect(env, returnPath, "rate_limited");
  }
  await recordAttempt(env, `google:start:${ip}`, windowMs);

  const state = randomToken(32);
  const codeVerifier = randomToken(48);
  const challenge = b64urlEncode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier))),
  );
  await env.DB.prepare(
    "INSERT INTO google_auth_tokens(id,kind,token_hash,code_verifier,return_path,expires_at,created_at) VALUES(?,'state',?,?,?,?,?)",
  )
    .bind(
      crypto.randomUUID(),
      await sha256Hex(state),
      codeVerifier,
      returnPath,
      new Date(Date.now() + GOOGLE_STATE_TTL_MS).toISOString(),
      nowIso(),
    )
    .run();

  const authUrl = new URL(clean(env.GOOGLE_AUTH_URL, 300) || "https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clean(env.GOOGLE_CLIENT_ID, 200));
  authUrl.searchParams.set("redirect_uri", googleRedirectUri(request));
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("prompt", "select_account");
  return redirectTo(authUrl.toString());
}

// JWKS de Google cacheado en memoria del isolate; si llega un kid que
// no está, se refresca una vez (rotación de llaves de Google).
let googleJwksCache = { keys: new Map(), fetchedAt: 0 };

async function googleKey(env, kid) {
  const fresh = Date.now() - googleJwksCache.fetchedAt < 60 * 60 * 1000;
  if (!fresh || !googleJwksCache.keys.has(kid)) {
    const jwksUrl = clean(env.GOOGLE_JWKS_URL, 300) || "https://www.googleapis.com/oauth2/v3/certs";
    const response = await fetch(jwksUrl);
    if (!response.ok) throw new Error("google_jwks");
    const body = await response.json();
    const keys = new Map();
    for (const jwk of body.keys || []) {
      if (jwk.kid && jwk.kty === "RSA") keys.set(jwk.kid, jwk);
    }
    googleJwksCache = { keys, fetchedAt: Date.now() };
  }
  return googleJwksCache.keys.get(kid) || null;
}

/** Verifica el ID token de Google (RS256/JWKS, aud/iss/exp). */
async function verifyGoogleIdToken(env, idToken) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("google_token");
  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  } catch {
    throw new Error("google_token");
  }
  if (header.alg !== "RS256" || !header.kid) throw new Error("google_token");
  const jwk = await googleKey(env, header.kid);
  if (!jwk) throw new Error("google_token");
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  const now = Math.floor(Date.now() / 1000);
  const issuers = new Set(["accounts.google.com", "https://accounts.google.com"]);
  if (
    !valid ||
    !issuers.has(payload.iss) ||
    payload.aud !== clean(env.GOOGLE_CLIENT_ID, 200) ||
    !payload.sub ||
    !payload.exp ||
    payload.exp <= now
  ) {
    throw new Error("google_token");
  }
  return payload;
}

/**
 * Resolución de cuenta compartida por GIS y por el callback OAuth:
 * por google_sub, luego por correo verificado; sin cuenta = rechazo
 * (Google no da de alta a nadie), inactiva, sub en conflicto y
 * superficie equivocada (portal=worker, crm=staff) también rechazan.
 * Vincula google_sub y display_name la primera vez. Devuelve
 * {account} o {errorCode}; la auditoría es la misma en ambas rutas.
 */
async function resolveGoogleAccount(env, payload, returnPath) {
  const sub = clean(payload.sub, 255);
  const email = normalizeEmail(payload.email);
  if (payload.email_verified !== true || !isEmail(email)) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "unverified_email" });
    return { errorCode: "unverified_email" };
  }

  const bySub = await env.DB.prepare(
    "SELECT id,email,role,display_name,active,google_sub FROM accounts WHERE google_sub=?",
  )
    .bind(sub)
    .first();
  const byEmail = await env.DB.prepare(
    "SELECT id,email,role,display_name,active,google_sub FROM accounts WHERE email=?",
  )
    .bind(email)
    .first();

  if (bySub && byEmail && bySub.id !== byEmail.id) {
    await audit(env, "auth.google_rejected", null, "account", byEmail.id, { reason: "sub_conflict" });
    return { errorCode: "sub_conflict" };
  }
  const account = bySub || byEmail;
  if (!account) {
    // Sin cuenta no hay acceso: prestadores nacen de Reclutamiento y el
    // personal lo crea el director. Google no da de alta a nadie.
    await audit(env, "auth.google_rejected", null, null, null, { reason: "no_account", email });
    return { errorCode: "no_account" };
  }
  if (account.active !== 1) {
    await audit(env, "auth.google_rejected", null, "account", account.id, { reason: "inactive" });
    return { errorCode: "inactive" };
  }
  if (account.google_sub && account.google_sub !== sub) {
    await audit(env, "auth.google_rejected", null, "account", account.id, { reason: "sub_conflict" });
    return { errorCode: "sub_conflict" };
  }

  const surface = GOOGLE_RETURN_PATHS[returnPath].surface;
  const surfaceOk = surface === "portal" ? account.role === "worker" : account.role !== "worker";
  if (!surfaceOk) {
    await audit(env, "auth.google_rejected", null, "account", account.id, {
      reason: "wrong_surface",
      returnPath,
    });
    return { errorCode: "wrong_surface" };
  }

  if (!account.google_sub) {
    await env.DB.prepare("UPDATE accounts SET google_sub=?,updated_at=? WHERE id=?")
      .bind(sub, nowIso(), account.id)
      .run();
    account.google_sub = sub;
    await audit(env, "auth.google_linked", account, "account", account.id, null);
  }
  if (!account.display_name && clean(payload.name, 120)) {
    await env.DB.prepare("UPDATE accounts SET display_name=?,updated_at=? WHERE id=?")
      .bind(clean(payload.name, 120), nowIso(), account.id)
      .run();
    account.display_name = clean(payload.name, 120);
  }
  return { account };
}

/**
 * Ruta GIS: recibe el ID token directo del botón oficial de Google.
 * Sin GOOGLE_CLIENT_SECRET: la firma RS256/JWKS + aud/iss/exp y el
 * nonce de un solo uso (marcado usado ANTES de procesar) son la
 * prueba. La superficie sale del return_path guardado con el nonce,
 * no de lo que mande el cliente.
 */
async function googleIdToken(request, env) {
  const ip = clientIp(request);
  const windowMs = 15 * 60 * 1000;
  if ((await attemptCount(env, `google:idtoken:${ip}`, windowMs)) >= 10) {
    return googleJsonError(request, "rate_limited");
  }
  await recordAttempt(env, `google:idtoken:${ip}`, windowMs);
  if (!googleClientId(env)) return googleJsonError(request, "not_configured");

  const body = await readBody(request);
  const credential = String(body.credential ?? "").trim().slice(0, 8000);
  const nonce = clean(body.nonce, 200);
  const requestedReturn = clean(body.return, 40);
  if (!credential || !nonce || (requestedReturn && !GOOGLE_RETURN_PATHS[requestedReturn])) {
    return json(request, { error: GOOGLE_ERROR_MESSAGES.failed, code: "failed" }, 400);
  }

  const nonceRow = await env.DB.prepare(
    "SELECT id,return_path,expires_at,used_at FROM google_auth_tokens WHERE kind='state' AND token_hash=?",
  )
    .bind(await sha256Hex(nonce))
    .first();
  if (!nonceRow || nonceRow.used_at || Date.parse(nonceRow.expires_at) <= Date.now()) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "nonce" });
    return googleJsonError(request, "failed");
  }
  const returnPath = GOOGLE_RETURN_PATHS[nonceRow.return_path] ? nonceRow.return_path : "/portal/";
  if (requestedReturn && requestedReturn !== returnPath) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "nonce_return" });
    return googleJsonError(request, "failed");
  }
  // Un solo uso: se marca usado antes de verificar/procesar, con
  // condición used_at IS NULL para que dos envíos simultáneos no
  // puedan gastar el mismo nonce.
  const spent = await env.DB.prepare(
    "UPDATE google_auth_tokens SET used_at=? WHERE id=? AND used_at IS NULL",
  )
    .bind(nowIso(), nonceRow.id)
    .run();
  if (spent?.meta && spent.meta.changes === 0) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "nonce" });
    return googleJsonError(request, "failed");
  }

  let payload;
  try {
    payload = await verifyGoogleIdToken(env, credential);
  } catch {
    await audit(env, "auth.google_failed", null, null, null, { returnPath });
    return googleJsonError(request, "failed");
  }
  if (!payload.nonce || !timingSafeEqual(String(payload.nonce), nonce)) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "nonce_mismatch" });
    return googleJsonError(request, "failed");
  }

  const resolved = await resolveGoogleAccount(env, payload, returnPath);
  if (resolved.errorCode) return googleJsonError(request, resolved.errorCode);
  const account = resolved.account;

  await clearAttempts(env, `login:email:${account.email}`);
  await env.DB.prepare("UPDATE accounts SET last_login_at=? WHERE id=?")
    .bind(nowIso(), account.id)
    .run();
  const session = await issueSession(env, account);
  await audit(env, "auth.google_login", account, "account", account.id, { returnPath });
  return json(request, { ...session, account: await publicAccount(env, account) });
}

async function googleCallback(request, env, url) {
  // El return real sale del state guardado; si el state no sirve, el
  // error vuelve al login del portal (superficie por defecto).
  let returnPath = "/portal/";
  const ip = clientIp(request);
  const windowMs = 15 * 60 * 1000;
  if ((await attemptCount(env, `google:callback:${ip}`, windowMs)) >= 20) {
    return googleErrorRedirect(env, returnPath, "rate_limited");
  }
  await recordAttempt(env, `google:callback:${ip}`, windowMs);
  if (!googleConfigured(env)) return googleErrorRedirect(env, returnPath, "not_configured");

  if (url.searchParams.get("error")) {
    return googleErrorRedirect(env, returnPath, "cancelled");
  }
  const code = clean(url.searchParams.get("code"), 500);
  const state = clean(url.searchParams.get("state"), 200);
  if (!code || !state) return googleErrorRedirect(env, returnPath, "failed");

  const stateRow = await env.DB.prepare(
    "SELECT id,code_verifier,return_path,expires_at,used_at FROM google_auth_tokens WHERE kind='state' AND token_hash=?",
  )
    .bind(await sha256Hex(state))
    .first();
  if (!stateRow || stateRow.used_at || Date.parse(stateRow.expires_at) <= Date.now()) {
    await audit(env, "auth.google_rejected", null, null, null, { reason: "state" });
    return googleErrorRedirect(env, returnPath, "failed");
  }
  returnPath = GOOGLE_RETURN_PATHS[stateRow.return_path] ? stateRow.return_path : "/portal/";
  await env.DB.prepare("UPDATE google_auth_tokens SET used_at=? WHERE id=?")
    .bind(nowIso(), stateRow.id)
    .run();

  // Intercambio del código por el ID token (con PKCE y secreto).
  let payload;
  try {
    const tokenUrl = clean(env.GOOGLE_TOKEN_URL, 300) || "https://oauth2.googleapis.com/token";
    const response = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clean(env.GOOGLE_CLIENT_ID, 200),
        client_secret: clean(env.GOOGLE_CLIENT_SECRET, 500),
        redirect_uri: googleRedirectUri(request),
        grant_type: "authorization_code",
        code_verifier: stateRow.code_verifier,
      }).toString(),
    });
    if (!response.ok) throw new Error("google_exchange");
    const tokens = await response.json();
    payload = await verifyGoogleIdToken(env, tokens.id_token);
  } catch {
    await audit(env, "auth.google_failed", null, null, null, { returnPath });
    return googleErrorRedirect(env, returnPath, "failed");
  }

  const resolved = await resolveGoogleAccount(env, payload, returnPath);
  if (resolved.errorCode) return googleErrorRedirect(env, returnPath, resolved.errorCode);
  const account = resolved.account;

  const loginCode = randomToken(32);
  await env.DB.prepare(
    "INSERT INTO google_auth_tokens(id,kind,token_hash,account_id,return_path,expires_at,created_at) VALUES(?,'code',?,?,?,?,?)",
  )
    .bind(
      crypto.randomUUID(),
      await sha256Hex(loginCode),
      account.id,
      returnPath,
      new Date(Date.now() + GOOGLE_CODE_TTL_MS).toISOString(),
      nowIso(),
    )
    .run();
  await audit(env, "auth.google_login", account, "account", account.id, { returnPath });
  return redirectTo(
    `${siteUrl(env)}${returnPath}?google_code=${encodeURIComponent(loginCode)}`,
  );
}

/** Canjea el código de un solo uso del callback por la sesión propia. */
async function googleExchange(request, env) {
  const ip = clientIp(request);
  const windowMs = 15 * 60 * 1000;
  if ((await attemptCount(env, `google:exchange:${ip}`, windowMs)) >= 10) {
    return json(request, { error: "Demasiados intentos. Espera unos minutos y vuelve a intentar." }, 429);
  }
  await recordAttempt(env, `google:exchange:${ip}`, windowMs);
  const body = await readBody(request);
  const code = clean(body.code, 200);
  if (!code) return json(request, { error: "El acceso con Google venció. Intenta de nuevo." }, 400);
  const row = await env.DB.prepare(
    "SELECT id,account_id,expires_at,used_at FROM google_auth_tokens WHERE kind='code' AND token_hash=?",
  )
    .bind(await sha256Hex(code))
    .first();
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
    return json(request, { error: "El acceso con Google venció. Intenta de nuevo." }, 400);
  }
  await env.DB.prepare("UPDATE google_auth_tokens SET used_at=? WHERE id=?")
    .bind(nowIso(), row.id)
    .run();
  const account = await env.DB.prepare(
    "SELECT id,email,role,display_name,active FROM accounts WHERE id=?",
  )
    .bind(row.account_id)
    .first();
  if (!account || account.active !== 1) {
    return json(request, { error: "Inicia sesión." }, 401);
  }
  await clearAttempts(env, `login:email:${account.email}`);
  await env.DB.prepare("UPDATE accounts SET last_login_at=? WHERE id=?")
    .bind(nowIso(), account.id)
    .run();
  const session = await issueSession(env, account);
  return json(request, { ...session, account: await publicAccount(env, account) });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return json(request, { ok: true, service: "shinext-auth" });
      }
      if (request.method === "POST" && url.pathname === "/auth/login") return await login(request, env);
      if (request.method === "GET" && url.pathname === "/auth/capabilities") return await capabilities(request, env);
      if (request.method === "GET" && url.pathname === "/auth/google/nonce") return await googleNonce(request, env, url);
      if (request.method === "POST" && url.pathname === "/auth/google/idtoken") return await googleIdToken(request, env);
      if (request.method === "GET" && url.pathname === "/auth/google/start") return await googleStart(request, env, url);
      if (request.method === "GET" && url.pathname === "/auth/google/callback") return await googleCallback(request, env, url);
      if (request.method === "POST" && url.pathname === "/auth/google/exchange") return await googleExchange(request, env);
      if (request.method === "POST" && url.pathname === "/auth/refresh") return await refresh(request, env);
      if (request.method === "POST" && url.pathname === "/auth/logout") return await logout(request, env);
      if (request.method === "POST" && url.pathname === "/auth/forgot") return await forgot(request, env);
      if (request.method === "POST" && url.pathname === "/auth/reset") return await resetPassword(request, env);
      if (request.method === "GET" && url.pathname === "/auth/me") return await me(request, env);
      if (request.method === "POST" && url.pathname === "/auth/bootstrap") return await bootstrap(request, env);
      if (request.method === "POST" && url.pathname === "/auth/internal/worker-account") return await internalWorkerAccount(request, env);
      if (request.method === "POST" && url.pathname === "/auth/accounts") return await createAccount(request, env);
      if (request.method === "GET" && url.pathname === "/auth/accounts") return await listAccounts(request, env);
      const accountMatch = url.pathname.match(/^\/auth\/accounts\/([^/]+)$/);
      if (request.method === "PATCH" && accountMatch) return await updateAccount(request, env, accountMatch[1]);
      const resetMatch = url.pathname.match(/^\/auth\/accounts\/([^/]+)\/send-reset$/);
      if (request.method === "POST" && resetMatch) return await sendResetLink(request, env, resetMatch[1]);
      return json(request, { error: "Not found" }, 404);
    } catch (error) {
      const message = String(error?.message || error);
      if (message === "legacy_session") {
        return json(
          request,
          {
            error: "Tu sesión anterior ya no es válida. Inicia sesión de nuevo.",
            code: "legacy_session",
          },
          401,
        );
      }
      if (message === "unauthenticated") return json(request, { error: "Inicia sesión." }, 401);
      if (message === "forbidden") return json(request, { error: "No autorizado." }, 403);
      return json(request, { error: "No se pudo completar la operación." }, 500);
    }
  },
};
