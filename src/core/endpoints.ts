// Remote service endpoints. Overridable (as a whole or partially) through the
// TWOGARMIN_ENDPOINTS environment variable containing JSON — used by the
// end-to-end tests to point the app at a local mock server.

export interface Endpoints {
  /** MyWhoosh login API. */
  mywhooshLogin: string
  /** MyWhoosh activities API base (ends with a slash). */
  mywhooshApi: string
  /** Strava website root, e.g. https://www.strava.com */
  strava: string
  /** URL of the OAuth consumer key/secret used by Garmin Connect mobile. */
  garminConsumer: string
  /**
   * Template for Garmin hosts; `{sub}` is replaced by `sso` or `connectapi`
   * and `{domain}` by the configured domain (garmin.com / garmin.cn).
   */
  garminHost: string
}

export const DEFAULT_ENDPOINTS: Endpoints = {
  mywhooshLogin: 'https://services.mywhoosh.com/http-service/api/login',
  mywhooshApi: 'https://service14.mywhoosh.com/v2/',
  strava: 'https://www.strava.com',
  garminConsumer: 'https://thegarth.s3.amazonaws.com/oauth_consumer.json',
  garminHost: 'https://{sub}.{domain}',
}

export function resolveEndpoints(env: NodeJS.ProcessEnv = process.env): Endpoints {
  const raw = env.TWOGARMIN_ENDPOINTS
  if (!raw) return { ...DEFAULT_ENDPOINTS }
  let overrides: Partial<Endpoints>
  try {
    overrides = JSON.parse(raw) as Partial<Endpoints>
  } catch {
    throw new Error('TWOGARMIN_ENDPOINTS is not valid JSON')
  }
  const result = { ...DEFAULT_ENDPOINTS }
  for (const key of Object.keys(DEFAULT_ENDPOINTS) as (keyof Endpoints)[]) {
    const value = overrides[key]
    if (typeof value === 'string' && value) result[key] = value
  }
  return result
}

export function garminUrl(endpoints: Endpoints, sub: 'sso' | 'connectapi', domain: string): string {
  return endpoints.garminHost.replace('{sub}', sub).replace('{domain}', domain)
}
