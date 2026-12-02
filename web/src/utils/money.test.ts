import { describe, expect, test } from 'vitest'
import { currencyFractionDigits, formatMinorUnits, formatMoney } from './money'

describe('formatMoney', () => {
  test('formats in the given currency', () => {
    expect(formatMoney(1234.5, 'USD')).toBe('$1,234.50')
    expect(formatMoney(17415, 'JPY')).toBe('¥17,415')
  })
})

describe('currencyFractionDigits', () => {
  test('returns minor unit precision per currency', () => {
    expect(currencyFractionDigits('USD')).toBe(2)
    expect(currencyFractionDigits('JPY')).toBe(0)
  })
})

describe('formatMinorUnits', () => {
  test('converts minor units according to currency precision', () => {
    expect(formatMinorUnits(10300, 'USD')).toBe('$103.00')
    expect(formatMinorUnits(17937, 'JPY')).toBe('¥17,937')
  })
})
