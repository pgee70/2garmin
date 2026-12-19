// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { cachedImg, h, icon, replaceChildren } from '../../../src/renderer/dom'
import {
  countByFilter,
  formatDate,
  formatDistance,
  formatDuration,
  formatNumber,
  formatTime,
  matchesFilter,
  plural,
  STATUS_LABELS,
  uploadable,
} from '../../../src/renderer/format'
import { activity } from './fake-api'

describe('format', () => {
  it('formats durations, distances and numbers', () => {
    expect(formatDuration(3700)).toBe('1:01:40')
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(undefined)).toBe('—')
    expect(formatDuration(0)).toBe('—')
    expect(formatDistance(30500)).toBe('30.5 km')
    expect(formatDistance(123_456)).toBe('123 km')
    expect(formatDistance(800)).toBe('800 m')
    expect(formatDistance(undefined)).toBe('—')
    expect(formatNumber(209.6, 'W')).toBe('210 W')
    expect(formatNumber(0, 'W')).toBe('—')
  })

  it('formats dates defensively', () => {
    expect(formatDate(null)).toBe('—')
    expect(formatDate('garbage')).toBe('—')
    expect(formatDate('2026-11-02T06:30:00Z', 'en-AU')).toMatch(/2026/)
    expect(formatTime('2026-11-02T06:30:00Z')).toMatch(/\d{2}:\d{2}:\d{2}/)
    expect(formatTime('nope')).toBe('')
  })

  it('pluralises', () => {
    expect(plural(1, 'activity')).toBe('1 activity')
    expect(plural(2, 'activity')).toBe('2 activities')
    expect(plural(0, 'ride')).toBe('0 rides')
  })

  it('filters and counts by status', () => {
    const items = (
      ['new', 'uploaded', 'duplicate', 'on-garmin', 'failed', 'export-failed'] as const
    ).map(status => activity({ id: status, status }))
    expect(countByFilter(items)).toEqual({ all: 6, pending: 2, synced: 3, failed: 2 })
    expect(uploadable(items).map(i => i.id)).toEqual(['new', 'failed'])
    expect(matchesFilter(items[0]!, 'all')).toBe(true)
    expect(Object.keys(STATUS_LABELS)).toHaveLength(6)
  })
})

describe('dom', () => {
  it('builds elements with props, events and children', () => {
    let clicked = 0
    const el = h(
      'button',
      {
        class: 'btn',
        title: 'x',
        disabled: false,
        hidden: true,
        onClick: () => clicked++,
        dataset: { id: '7' },
        style: 'width: 10px',
      },
      'Go',
      0,
      null,
      [h('span', null, 'nested')],
    )
    el.click()
    expect(clicked).toBe(1)
    expect(el.className).toBe('btn')
    expect(el.hasAttribute('disabled')).toBe(false)
    expect(el.hasAttribute('hidden')).toBe(true)
    expect(el.dataset.id).toBe('7')
    expect(el.style.width).toBe('10px')
    expect(el.textContent).toBe('Go0nested')
    const input = h('input', { value: 'v', checked: true })
    expect(input.value).toBe('v')
    expect(input.checked).toBe(true)
  })

  it('reuses cached images across renders', () => {
    const a = cachedImg('k', { src: 'a.png' })
    expect(cachedImg('k', { src: 'other.png' })).toBe(a)
    expect(cachedImg('k2', { src: 'a.png' })).not.toBe(a)
  })

  it('replaces children and renders icons', () => {
    const parent = h('div', null, 'old')
    replaceChildren(parent, h('b', null, 'new'))
    expect(parent.innerHTML).toBe('<b>new</b>')
    expect(icon('upload').tagName.toLowerCase()).toBe('svg')
    expect(icon('unknown-icon').innerHTML).toBe('')
  })
})
