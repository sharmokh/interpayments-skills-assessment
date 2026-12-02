const formatters = new Map<string, Intl.NumberFormat>()

const formatter = (currency: string) => {
  if (!formatters.has(currency)) {
    formatters.set(currency, new Intl.NumberFormat('en-US', { style: 'currency', currency }))
  }
  return formatters.get(currency)!
}

export const formatMoney = (amount: number, currency: string) => formatter(currency).format(amount)

export const currencyFractionDigits = (currency: string) =>
  formatter(currency).resolvedOptions().maximumFractionDigits ?? 2

export const formatMinorUnits = (minor: number, currency: string) => {
  const digits = currencyFractionDigits(currency)
  return formatMoney(minor / 10 ** digits, currency)
}
