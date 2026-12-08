// A small expect() for node:test, with the matchers inloop's tests use. toEqual leaves out
// properties that are undefined, as toMatchObject does on top of that for every key not named.

import { inspect } from 'node:util'

const MATCHER = Symbol('matcher')
type Matcher = { [MATCHER]: (actual: unknown) => boolean; label: string }

function isMatcher(value: unknown): value is Matcher {
  return !!value && typeof value === 'object' && MATCHER in (value as object)
}

function equal(actual: unknown, expected: unknown, partial: boolean): boolean {
  if (isMatcher(expected)) return expected[MATCHER](actual)
  if (Object.is(actual, expected)) return true
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => equal(actual[i], e, partial))
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false
    const a = actual as Record<string, unknown>
    const e = expected as Record<string, unknown>
    const named = Object.keys(e).filter((k) => e[k] !== undefined)
    if (!partial) {
      const own = Object.keys(a).filter((k) => a[k] !== undefined)
      if (own.length !== named.length) return false
    }
    return named.every((k) => k in a && equal(a[k], e[k], partial))
  }
  return false
}

const show = (value: unknown) => (isMatcher(value) ? value.label : inspect(value, { depth: 8, breakLength: 120, maxStringLength: 4000 }))

export function expect(actual: unknown, message = '') {
  const matchers = (negate: boolean) => {
    const check = (passed: boolean, what: string, ...expected: unknown[]) => {
      if (passed !== negate) return
      const head = (message ? message + ': ' : '') + 'expected ' + show(actual) + (negate ? ' not ' : ' ') + what
      throw new Error(expected.length ? head + ' ' + show(expected[0]) : head)
    }
    return {
      // a promise that is refused, as a write outside .inloop/ is
      rejects: async () => {
        let refused = false
        try {
          await actual
        } catch {
          refused = true
        }
        check(refused, 'to be refused')
      },
      toBe: (expected: unknown) => check(Object.is(actual, expected), 'to be', expected),
      toEqual: (expected: unknown) => check(equal(actual, expected, false), 'to equal', expected),
      toMatchObject: (expected: unknown) => check(equal(actual, expected, true), 'to match', expected),
      toContain: (expected: unknown) =>
        check(typeof actual === 'string' ? actual.includes(String(expected)) : Array.isArray(actual) && actual.some((x) => equal(x, expected, false)), 'to contain', expected),
      toStartWith: (expected: string) => check(typeof actual === 'string' && actual.startsWith(expected), 'to start with', expected),
      toMatch: (expected: RegExp) => check(typeof actual === 'string' && expected.test(actual), 'to match', expected),
      toHaveLength: (expected: number) => check((actual as { length?: number } | null)?.length === expected, 'to have length', expected),
      toBeDefined: () => check(actual !== undefined, 'to be defined'),
      toBeLessThan: (expected: number) => check(typeof actual === 'number' && actual < expected, 'to be less than', expected),
      toBeLessThanOrEqual: (expected: number) => check(typeof actual === 'number' && actual <= expected, 'to be at most', expected),
      toBeGreaterThan: (expected: number) => check(typeof actual === 'number' && actual > expected, 'to be greater than', expected),
    }
  }
  return { ...matchers(false), not: matchers(true) }
}

// A value that matches any object holding these properties
expect.objectContaining = (expected: Record<string, unknown>): Matcher => ({
  [MATCHER]: (actual: unknown) => equal(actual, expected, true),
  label: 'objectContaining(' + inspect(expected, { depth: 4 }) + ')',
})
