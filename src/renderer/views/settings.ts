import type { SettingKey, SettingView, SettingsValues } from '../../shared/types'
import type { App } from '../app'
import { h, icon } from '../dom'

interface FieldSpec {
  key: SettingKey
  label: string
  type?: 'text' | 'email' | 'password' | 'number' | 'select'
  options?: [string, string][]
  help?: string
  placeholder?: string
  step?: string
}

const SECTIONS: { title: string; description?: string; fields: FieldSpec[] }[] = [
  {
    title: 'Garmin Connect',
    description:
      'Where activities are uploaded. Your password is only sent to Garmin; after signing in, a session token is kept and reused for about a year.',
    fields: [
      { key: 'GARMIN_EMAIL', label: 'Email', type: 'email', placeholder: 'you@example.com' },
      {
        key: 'GARMIN_PASSWORD',
        label: 'Password',
        type: 'password',
        help: 'Optional — leave empty to be asked when needed.',
      },
      {
        key: 'GARMIN_DOMAIN',
        label: 'Region',
        type: 'select',
        options: [
          ['garmin.com', 'International (garmin.com)'],
          ['garmin.cn', 'China (garmin.cn)'],
        ],
      },
    ],
  },
  {
    title: 'MyWhoosh',
    fields: [
      { key: 'MYWHOOSH_EMAIL', label: 'Email', type: 'email', placeholder: 'you@example.com' },
      {
        key: 'MYWHOOSH_PASSWORD',
        label: 'Password',
        type: 'password',
        help: 'Optional — leave empty to be asked when needed.',
      },
      {
        key: 'MYWHOOSH_DAYS',
        label: 'Fetch rides from the last … days',
        type: 'number',
        help: '0 fetches your whole history.',
      },
    ],
  },
  {
    title: 'Strava',
    description:
      'Strava is accessed through its website in a login window; only the session cookie is kept.',
    fields: [
      {
        key: 'STRAVA_SPORT_TYPE',
        label: 'Sport type',
        type: 'select',
        help: 'Which activities to list, and the sport written to converted FIT files.',
      },
    ],
  },
  {
    title: 'Athlete profile',
    description:
      'Used for the calorie estimate and maximum heart rate in FIT files converted from Strava TCX files.',
    fields: [
      { key: 'AGE', label: 'Age', type: 'number' },
      { key: 'WEIGHT_KG', label: 'Weight (kg)', type: 'number', step: '0.1' },
      { key: 'VO2MAX', label: 'VO2max', type: 'number', step: '0.1' },
    ],
  },
  {
    title: 'Converted files',
    description:
      'Garmin Connect places activities in time and space using these. The fallback position is only used for activities without any GPS data (indoor workouts) — without one Garmin shows them in GMT.',
    fields: [
      { key: 'TIMEZONE', label: 'Timezone (IANA)', placeholder: 'Europe/London' },
      {
        key: 'DEFAULT_LATITUDE',
        label: 'Fallback latitude',
        type: 'number',
        step: 'any',
        placeholder: '51.4779',
      },
      {
        key: 'DEFAULT_LONGITUDE',
        label: 'Fallback longitude',
        type: 'number',
        step: 'any',
        placeholder: '-0.0015',
      },
    ],
  },
]

export function renderSettings(app: App): HTMLElement {
  const views = new Map((app.settingsCache ?? []).map(v => [v.key, v]))
  const inputs = new Map<SettingKey, HTMLInputElement | HTMLSelectElement>()
  const cleared = new Set<SettingKey>()
  const dirty = new Set<SettingKey>()
  const info = app.state.info

  const field = (spec: FieldSpec) => {
    const view: SettingView = views.get(spec.key) ?? {
      key: spec.key,
      value: '',
      hasValue: false,
      origin: 'default',
      secret: spec.type === 'password',
    }
    let control: HTMLInputElement | HTMLSelectElement
    if (spec.type === 'select') {
      const options =
        spec.key === 'STRAVA_SPORT_TYPE'
          ? (info?.sportTypes ?? []).map(s => [s.value, s.label] as [string, string])
          : (spec.options ?? [])
      control = h(
        'select',
        { id: `setting-${spec.key}`, 'data-testid': `setting-${spec.key}` },
        options.map(([value, label]) =>
          h('option', { value, selected: value === view.value }, label),
        ),
      )
    } else {
      control = h('input', {
        id: `setting-${spec.key}`,
        type: spec.type ?? 'text',
        value: view.secret ? '' : view.value,
        placeholder: view.secret && view.hasValue ? '•••••••• (saved)' : (spec.placeholder ?? ''),
        step: spec.step,
        autocomplete: spec.type === 'password' ? 'new-password' : 'off',
        'data-testid': `setting-${spec.key}`,
      })
    }
    inputs.set(spec.key, control)
    const markDirty = () => dirty.add(spec.key)
    control.addEventListener('input', markDirty)
    control.addEventListener('change', markDirty)
    const clearButton =
      view.secret && view.hasValue && view.origin === 'app'
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn ghost small',
              onClick: (e: Event) => {
                cleared.add(spec.key)
                ;(control as HTMLInputElement).placeholder = 'Will be removed when you save'
                ;(e.currentTarget as HTMLButtonElement).disabled = true
              },
            },
            'Forget',
          )
        : null
    return h(
      'div',
      { class: 'field' },
      h(
        'label',
        { for: `setting-${spec.key}` },
        spec.label,
        view.hasValue && view.origin === 'default'
          ? h('span', { class: 'origin' }, 'default')
          : null,
      ),
      h('div', { class: 'field-control' }, control, clearButton),
      spec.help ? h('small', { class: 'muted' }, spec.help) : null,
    )
  }

  const collect = (): SettingsValues => {
    const values: SettingsValues = {}
    for (const [key, control] of inputs) {
      const view = views.get(key)
      const value = view?.secret ? control.value : control.value.trim()
      if (view?.secret) {
        if (cleared.has(key)) values[key] = ''
        else if (value) values[key] = value
        continue
      }
      // only persist fields the user edited and that differ from what is in effect
      if (dirty.has(key) && value !== (view?.value ?? '')) values[key] = value
    }
    return values
  }

  const save = async (e: Event) => {
    e.preventDefault()
    const values = collect()
    if (Object.keys(values).length === 0) {
      app.toast('Nothing changed.', 'info')
      return
    }
    const result = await app.run(() => app.api.invoke('settings:save', values), 'Settings saved.')
    if (result.ok) {
      await app.refreshSettings()
      app.renderNow(true)
    }
  }

  const importLegacy = async (pick: boolean) => {
    const result = await app.run(() =>
      app.api.invoke('migrate:run', pick ? { pickStravaFolder: true } : {}),
    )
    if (result.ok && result.value) {
      const s = result.value
      const parts = [
        s.garminTokens && 'Garmin session',
        s.mywhooshSession && 'MyWhoosh session',
        s.mywhooshSynced && `${s.mywhooshSynced} synced MyWhoosh rides`,
        s.stravaCookie && 'Strava session',
        s.stravaActivities && `${s.stravaActivities} Strava activities`,
        s.stravaUploaded && `${s.stravaUploaded} uploaded`,
        s.stravaFiles && `${s.stravaFiles} FIT files`,
      ].filter(Boolean)
      app.toast(
        parts.length ? `Imported ${parts.join(', ')}.` : s.messages.join(' '),
        parts.length ? 'success' : 'info',
      )
      await Promise.all([
        app.loadActivities('mywhoosh'),
        app.loadActivities('strava'),
        app.refreshSettings(),
      ])
      app.state.connections = await app.api.invoke('connections:get')
      app.renderNow(true)
    }
  }

  const garmin = app.state.connections.garmin

  return h(
    'div',
    { class: 'settings' },
    h(
      'header',
      { class: 'settings-header' },
      h('h1', null, 'Settings'),
      // outside the form (so it can stay pinned); `form` associates it
      h(
        'button',
        {
          type: 'submit',
          form: 'settings-form',
          class: 'btn primary',
          'data-testid': 'settings-save',
        },
        icon('save', 16),
        'Save settings',
      ),
    ),
    h(
      'form',
      {
        id: 'settings-form',
        class: 'settings-form',
        onSubmit: save,
        'data-testid': 'settings-form',
      },
      SECTIONS.map(section =>
        h(
          'section',
          { class: 'card' },
          h('h2', null, section.title),
          section.description ? h('p', { class: 'muted' }, section.description) : null,
          h('div', { class: 'fields' }, section.fields.map(field)),
          section.title === 'Garmin Connect'
            ? h(
                'div',
                { class: 'inline-actions' },
                garmin.connected
                  ? [
                      h(
                        'span',
                        { class: 'pill ok' },
                        `Connected${garmin.account ? ` as ${garmin.account}` : ''}`,
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: 'btn ghost small',
                          onClick: async () => {
                            await app.run(() => app.api.invoke('garmin:disconnect'))
                          },
                          'data-testid': 'garmin-disconnect',
                        },
                        icon('unlink', 14),
                        'Disconnect',
                      ),
                    ]
                  : h(
                      'button',
                      { type: 'button', class: 'btn small', onClick: () => app.connectGarmin() },
                      icon('link', 14),
                      'Connect now',
                    ),
              )
            : null,
        ),
      ),
    ),
    h(
      'section',
      { class: 'card' },
      h('h2', null, 'Import from previous apps'),
      h(
        'p',
        { class: 'muted' },
        'Brings over sessions and upload history from MyWhoosh2Garmin (~/.mywhoosh2garmin) and the Strava Garmin Exporter app, so nothing is uploaded twice. Existing 2Garmin data is never overwritten.',
      ),
      h(
        'div',
        { class: 'inline-actions' },
        h(
          'button',
          { class: 'btn', onClick: () => importLegacy(false), 'data-testid': 'import' },
          icon('import', 16),
          'Import',
        ),
        h(
          'button',
          { class: 'btn ghost', onClick: () => importLegacy(true) },
          icon('folder', 16),
          'Choose a Strava exporter data folder…',
        ),
      ),
    ),
    h(
      'section',
      { class: 'card' },
      h('h2', null, 'Data & secrets'),
      h(
        'dl',
        { class: 'facts' },
        h('dt', null, 'Data folder'),
        h('dd', null, h('code', null, info?.dataDir ?? '')),
      ),
      h(
        'p',
        { class: 'muted' },
        'Settings are stored in the data folder. Passwords are optional — if saved, they are encrypted with your operating system’s keychain; otherwise you are asked when one is needed.',
      ),
      h(
        'button',
        { class: 'btn ghost', onClick: () => app.api.invoke('app:open-data-folder') },
        icon('folder', 16),
        'Open data folder',
      ),
    ),
    h(
      'section',
      { class: 'card about' },
      h('h2', null, 'About'),
      h('p', null, `2Garmin ${info?.version ?? ''} — free software under the GNU GPL v3.`),
      h(
        'p',
        { class: 'muted' },
        'Not affiliated with or endorsed by Garmin, MyWhoosh or Strava. Logos are trademarks of their owners and are used only to identify the services.',
      ),
      h(
        'button',
        {
          class: 'link',
          onClick: () => app.api.invoke('app:open-external', 'https://github.com/pgee70/2garmin'),
        },
        'github.com/pgee70/2garmin',
      ),
    ),
  )
}
