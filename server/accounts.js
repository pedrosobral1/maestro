import { createHash, randomBytes } from 'node:crypto'
import express from 'express'
import { EncryptJWT, jwtDecrypt } from 'jose'
import * as oidc from 'openid-client'

const sessionCookie = '__Host-maestro-session'
const attemptCookie = '__Host-maestro-login'
const cookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' }
const sessionMs = 7 * 24 * 60 * 60 * 1000
const tokenHash = token => createHash('sha256').update(token).digest('hex')

function cookie(req, name) {
  const prefix = name + '='
  const entry = req.get('Cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(prefix))
  return entry?.slice(prefix.length)
}

export function configuredAccounts(database, env = process.env) {
  const { MAESTRO_PUBLIC_ORIGIN, MAESTRO_OIDC_ISSUER, MAESTRO_OIDC_CLIENT_ID,
    MAESTRO_OIDC_CLIENT_SECRET, MAESTRO_ALLOWED_EMAILS } = env
  const settings = [MAESTRO_PUBLIC_ORIGIN, MAESTRO_OIDC_CLIENT_ID, MAESTRO_OIDC_CLIENT_SECRET, MAESTRO_ALLOWED_EMAILS]
  if (!settings.some(Boolean)) return null
  if (!database || !MAESTRO_OIDC_ISSUER || settings.some(value => !value?.trim())) {
    throw new Error('Configure Maestro PostgreSQL, HTTPS origin, and all OIDC account settings.')
  }
  const url = new URL(MAESTRO_PUBLIC_ORIGIN)
  const issuer = new URL(MAESTRO_OIDC_ISSUER)
  if (url.protocol !== 'https:' || url.href !== url.origin + '/' || issuer.protocol !== 'https:' ||
      issuer.username || issuer.password || issuer.search || issuer.hash) {
    throw new Error('Maestro requires an HTTPS origin and an HTTPS OIDC issuer.')
  }
  const allowedEmails = new Set(MAESTRO_ALLOWED_EMAILS.split(',').map(value => value.trim().toLowerCase()).filter(Boolean))
  if (!allowedEmails.size) throw new Error('Configure at least one invited email address.')

  let provider
  function configuration() {
    provider ??= oidc.discovery(issuer, MAESTRO_OIDC_CLIENT_ID, MAESTRO_OIDC_CLIENT_SECRET, undefined, {
      execute: [oidc.enableNonRepudiationChecks],
    }).catch(error => {
      provider = undefined
      throw error
    })
    return provider
  }

  return createAccounts({
    database, origin: url.origin, allowedEmails,
    async authorize(parameters) {
      return oidc.buildAuthorizationUrl(await configuration(), parameters).href
    },
    async exchange(callback, attempt) {
      const tokens = await oidc.authorizationCodeGrant(await configuration(), callback, {
        expectedState: attempt.state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier,
      })
      return tokens.claims()
    },
  })
}

export function createAccounts({ database, origin, allowedEmails, authorize, exchange }) {
  const router = express.Router()
  const encryptionKey = randomBytes(32)
  const callbackUrl = origin + '/api/account/callback'

  function sessionHash(req) {
    const token = cookie(req, sessionCookie)
    if (/^[A-Za-z0-9_-]{43}$/.test(token ?? '')) return tokenHash(token)
  }

  async function authenticateSession(req, res) {
    const hash = sessionHash(req)
    if (!hash) return
    if (!['GET', 'HEAD'].includes(req.method) && req.get('Origin') !== origin) {
      res.status(403).json({ error: 'Open your library from the Maestro website.' })
      return
    }
    const { rows: [session] } = await database.query(
      'SELECT owner, email FROM maestro_sessions WHERE token_hash = $1 AND expires_at > NOW()', [hash])
    if (session && allowedEmails.has(session.email)) return session.owner
  }

  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    next()
  })

  router.get('/session', async (req, res) => {
    const owner = await authenticateSession(req, res)
    if (res.headersSent) return
    res.json({
      authenticated: Boolean(owner),
      deviceNamespace: owner ? createHash('sha256').update(owner).digest('hex') : undefined,
    })
  })

  router.get('/login', async (_req, res) => {
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const verifier = oidc.randomPKCECodeVerifier()
    const redirect = await authorize({
      response_type: 'code', scope: 'openid email', redirect_uri: callbackUrl,
      state, nonce, code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    })
    const sealed = await new EncryptJWT({ state, nonce, verifier })
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setExpirationTime('10m').encrypt(encryptionKey)
    res.cookie(attemptCookie, sealed, { ...cookieOptions, maxAge: 600_000 })
    res.redirect(303, redirect)
  })

  router.get('/callback', async (req, res) => {
    res.clearCookie(attemptCookie, cookieOptions)
    const sealed = cookie(req, attemptCookie)
    const callback = new URL(callbackUrl)
    callback.search = req.originalUrl.split('?').slice(1).join('?')
    if (!sealed || sealed.length > 2048) return res.redirect(303, '/?signin=failed#library')
    let claims
    try {
      const { payload } = await jwtDecrypt(sealed, encryptionKey, {
        keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'], requiredClaims: ['exp'],
      })
      if (!callback.searchParams.get('code') || callback.searchParams.get('state') !== payload.state) {
        return res.redirect(303, '/?signin=failed#library')
      }
      claims = await exchange(callback, payload)
    } catch {
      return res.redirect(303, '/?signin=failed#library')
    }

    const email = typeof claims?.email === 'string' ? claims.email.trim().toLowerCase() : ''
    if (claims?.email_verified !== true || !allowedEmails.has(email) || typeof claims.sub !== 'string' || !claims.sub) {
      return res.redirect(303, '/?signin=invite#library')
    }
    const token = randomBytes(32).toString('base64url')
    await database.query('DELETE FROM maestro_sessions WHERE expires_at <= NOW() OR token_hash = $1', [sessionHash(req) ?? ''])
    await database.query('INSERT INTO maestro_sessions (token_hash, owner, email, expires_at) VALUES ($1, $2, $3, $4)', [
      tokenHash(token), claims.sub, email, new Date(Date.now() + sessionMs),
    ])
    res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: sessionMs })
    res.redirect(303, '/#library')
  })

  router.post('/logout', async (req, res) => {
    if (req.get('Origin') !== origin) return res.status(403).json({ error: 'Open Maestro to sign out.' })
    const hash = sessionHash(req)
    if (hash) await database.query('DELETE FROM maestro_sessions WHERE token_hash = $1', [hash])
    res.clearCookie(sessionCookie, cookieOptions)
    res.clearCookie(attemptCookie, cookieOptions)
    res.sendStatus(204)
  })

  router.use((_error, _req, res, _next) => {
    res.status(503).json({ error: 'Maestro sign-in is unavailable. Try again shortly.' })
  })
  return { router, authenticateSession }
}
