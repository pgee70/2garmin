// Garmin SSO login (with email MFA), OAuth1 → OAuth2 exchange.
// Ported from mywhoosh2garmin/garmin/sso.go via the Strava exporter; the flow
// follows garth (https://github.com/matin/garth).

import crypto from 'node:crypto'
import OAuth from 'oauth-1.0a'
import { CookieJar } from 'tough-cookie'
import { garminUrl, type Endpoints } from '../endpoints'
import { snippet, type FetchFn } from '../util'
import type { OAuth1Token, OAuth2Token } from './tokens'

export const SSO_USER_AGENT = 'com.garmin.android.apps.connectmobile'

const csrfRe = /name="_csrf"\s+value="(.+?)"/
const titleRe = /<title>(.+?)<\/title>/
const ticketRe = /embed\?ticket=([^"]+)"/

interface OAuthConsumer {
  consumer_key: string
  consumer_secret: string
}

/** Asks the user for the MFA code Garmin emailed; resolve '' or reject to cancel. */
export type MfaCodeProvider = (message: string) => Promise<string>

export class GarminLoginError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GarminLoginError'
  }
}

export interface SsoDeps {
  endpoints: Endpoints
  fetch?: FetchFn
}

/** Cookie-aware HTTP session that follows redirects manually (keeping every Set-Cookie). */
class SsoSession {
  private readonly jar = new CookieJar()
  private lastUrl = ''

  constructor(private readonly fetchFn: FetchFn) {}

  async request(
    method: 'GET' | 'POST',
    url: string,
    form: URLSearchParams | null,
    useReferer: boolean,
  ): Promise<string> {
    let currentUrl = url
    let currentMethod = method
    let body = form ? form.toString() : undefined
    for (let hop = 0; hop < 10; hop++) {
      const headers: Record<string, string> = { 'User-Agent': SSO_USER_AGENT }
      const cookie = await this.jar.getCookieString(currentUrl)
      if (cookie) headers.Cookie = cookie
      if (useReferer && this.lastUrl) headers.Referer = this.lastUrl
      if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded'

      const resp = await this.fetchFn(currentUrl, {
        method: currentMethod,
        headers,
        body,
        redirect: 'manual',
      })
      for (const setCookie of resp.headers.getSetCookie()) {
        await this.jar.setCookie(setCookie, currentUrl, { ignoreError: true })
      }
      const location = resp.headers.get('location')
      if (resp.status >= 300 && resp.status < 400 && location) {
        await resp.body?.cancel()
        currentUrl = new URL(location, currentUrl).toString()
        if (
          resp.status === 303 ||
          ((resp.status === 301 || resp.status === 302) && currentMethod === 'POST')
        ) {
          currentMethod = 'GET'
          body = undefined
        }
        continue
      }
      this.lastUrl = currentUrl
      const text = await resp.text()
      if (resp.status >= 400)
        throw new GarminLoginError(`Garmin SSO HTTP ${resp.status}: ${snippet(text)}`)
      return text
    }
    throw new GarminLoginError('Garmin SSO: too many redirects')
  }
}

export async function login(
  email: string,
  password: string,
  domain: string,
  deps: SsoDeps,
  mfaProvider?: MfaCodeProvider,
): Promise<{ oauth1: OAuth1Token; oauth2: OAuth2Token }> {
  const fetchFn = deps.fetch ?? fetch
  const consumer = await fetchConsumer(deps)
  const sess = new SsoSession(fetchFn)

  const ssoBase = garminUrl(deps.endpoints, 'sso', domain)
  const ssoEmbed = `${ssoBase}/sso/embed`
  const embedParams = new URLSearchParams({
    id: 'gauth-widget',
    embedWidget: 'true',
    gauthHost: `${ssoBase}/sso`,
  })
  const signinParams = new URLSearchParams({
    id: 'gauth-widget',
    embedWidget: 'true',
    gauthHost: ssoEmbed,
    service: ssoEmbed,
    source: ssoEmbed,
    redirectAfterAccountLoginUrl: ssoEmbed,
    redirectAfterAccountCreationUrl: ssoEmbed,
  })

  // 1. set cookies
  await sess.request('GET', `${ssoEmbed}?${embedParams}`, null, false)
  // 2. sign-in page → CSRF token
  let body = await sess.request('GET', `${ssoBase}/sso/signin?${signinParams}`, null, true)
  const csrf = csrfRe.exec(body)
  if (!csrf) throw new GarminLoginError('CSRF token not found in the Garmin sign-in page')
  // 3. submit credentials
  body = await sess.request(
    'POST',
    `${ssoBase}/sso/signin?${signinParams}`,
    new URLSearchParams({ username: email, password, embed: 'true', _csrf: csrf[1]! }),
    true,
  )

  let title = titleRe.exec(body)?.[1]
  if (!title) throw new GarminLoginError('Unexpected Garmin sign-in response (no title)')
  if (title.includes('MFA')) {
    if (!mfaProvider)
      throw new GarminLoginError('Garmin requires an MFA code but none can be entered')
    const code = (
      await mfaProvider('Garmin emailed you a 6-digit security code. Enter it to continue.')
    ).trim()
    if (!code) throw new GarminLoginError('MFA code entry was cancelled')
    body = await sess.request(
      'POST',
      `${ssoBase}/sso/verifyMFA/loginEnterMfaCode?${signinParams}`,
      new URLSearchParams({
        'mfa-code': code,
        embed: 'true',
        fromPage: 'setupEnterMFA',
        rememberMe: 'on',
      }),
      true,
    )
    title = titleRe.exec(body)?.[1]
    if (!title) throw new GarminLoginError('Unexpected Garmin MFA response (no title)')
  }
  if (title !== 'Success') {
    throw new GarminLoginError(
      `Garmin login failed: "${title}" — check your email, password and MFA code`,
    )
  }

  const ticket = ticketRe.exec(body)?.[1]
  if (!ticket) throw new GarminLoginError('Garmin login ticket not found')

  const oauth1 = await getOAuth1Token(consumer, ticket, domain, deps)
  const oauth2 = await exchangeOAuth2(consumer, oauth1, domain, deps)
  return { oauth1, oauth2 }
}

/** Uses the long-lived OAuth1 token to obtain a fresh OAuth2 token. */
export async function refreshOAuth2(oauth1: OAuth1Token, deps: SsoDeps): Promise<OAuth2Token> {
  const consumer = await fetchConsumer(deps)
  return exchangeOAuth2(consumer, oauth1, oauth1.domain || 'garmin.com', deps)
}

async function fetchConsumer(deps: SsoDeps): Promise<OAuthConsumer> {
  const resp = await (deps.fetch ?? fetch)(deps.endpoints.garminConsumer)
  if (resp.status !== 200)
    throw new GarminLoginError(`Could not fetch the Garmin OAuth consumer (HTTP ${resp.status})`)
  const consumer = (await resp.json()) as OAuthConsumer
  if (!consumer.consumer_key || !consumer.consumer_secret) {
    throw new GarminLoginError('Garmin OAuth consumer response is invalid')
  }
  return consumer
}

export function oauth1Signer(consumer: OAuthConsumer): OAuth {
  return new OAuth({
    consumer: { key: consumer.consumer_key, secret: consumer.consumer_secret },
    signature_method: 'HMAC-SHA1',
    hash_function: (base, key) => crypto.createHmac('sha1', key).update(base).digest('base64'),
  })
}

async function getOAuth1Token(
  consumer: OAuthConsumer,
  ticket: string,
  domain: string,
  deps: SsoDeps,
): Promise<OAuth1Token> {
  const oauth = oauth1Signer(consumer)
  const apiBase = garminUrl(deps.endpoints, 'connectapi', domain)
  const loginUrl = `${garminUrl(deps.endpoints, 'sso', domain)}/sso/embed`
  const url =
    `${apiBase}/oauth-service/oauth/preauthorized?ticket=${encodeURIComponent(ticket)}` +
    `&login-url=${encodeURIComponent(loginUrl)}&accepts-mfa-tokens=true`
  const auth = oauth.toHeader(oauth.authorize({ url, method: 'GET' }))
  const resp = await (deps.fetch ?? fetch)(url, {
    headers: { 'User-Agent': SSO_USER_AGENT, ...auth },
  })
  const body = await resp.text()
  if (resp.status !== 200)
    throw new GarminLoginError(`Garmin OAuth1 HTTP ${resp.status}: ${snippet(body)}`)
  const values = new URLSearchParams(body)
  const token: OAuth1Token = {
    oauth_token: values.get('oauth_token') ?? '',
    oauth_token_secret: values.get('oauth_token_secret') ?? '',
    domain,
  }
  if (!token.oauth_token || !token.oauth_token_secret)
    throw new GarminLoginError('Garmin returned no OAuth1 token')
  const mfaToken = values.get('mfa_token')
  const mfaExpiry = values.get('mfa_expiration_timestamp')
  if (mfaToken) token.mfa_token = mfaToken
  if (mfaExpiry) token.mfa_expiration_timestamp = mfaExpiry
  return token
}

async function exchangeOAuth2(
  consumer: OAuthConsumer,
  oauth1: OAuth1Token,
  domain: string,
  deps: SsoDeps,
): Promise<OAuth2Token> {
  const oauth = oauth1Signer(consumer)
  const url = `${garminUrl(deps.endpoints, 'connectapi', domain)}/oauth-service/oauth/exchange/user/2.0`
  const data = oauth1.mfa_token ? { mfa_token: oauth1.mfa_token } : undefined
  // form body params are part of the OAuth 1.0 signature
  const auth = oauth.toHeader(
    oauth.authorize(
      { url, method: 'POST', data },
      { key: oauth1.oauth_token, secret: oauth1.oauth_token_secret },
    ),
  )
  const resp = await (deps.fetch ?? fetch)(url, {
    method: 'POST',
    headers: {
      'User-Agent': SSO_USER_AGENT,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...auth,
    },
    body: data ? new URLSearchParams(data).toString() : undefined,
  })
  const text = await resp.text()
  if (resp.status !== 200)
    throw new GarminLoginError(`Garmin OAuth2 exchange HTTP ${resp.status}: ${snippet(text)}`)
  const raw = JSON.parse(text) as Omit<OAuth2Token, 'expires_at' | 'refresh_token_expires_at'>
  const now = Math.floor(Date.now() / 1000)
  return {
    ...raw,
    expires_at: now + raw.expires_in,
    refresh_token_expires_at: now + raw.refresh_token_expires_in,
  }
}
