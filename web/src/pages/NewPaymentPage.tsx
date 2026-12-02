import { useEffect, useState } from 'react'
import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Row } from 'antd'
import { useNavigate } from 'react-router-dom'
import { errorMessage } from '../api/client'
import { createPayment, quoteSurcharge, SurchargeQuote } from '../api/payments'
import { describeCard } from '../components/CardLabel'
import { useMerchant } from '../merchants/MerchantContext'
import { binOf, digitsOnly, formatCardNumber, isValidCardNumber, parseExpiry } from '../utils/card'
import { currencyFractionDigits, formatMoney } from '../utils/money'

type PaymentForm_Shape = {
  amount: number
  cardNumber: string
  expiry: string
  cvv: string
  customerName?: string
}

const surchargeLabel = (quote: SurchargeQuote | undefined, merchantRate: number): string => {
  if (merchantRate === 0) return 'Card surcharge (not enabled)'
  if (!quote) return 'Card surcharge'
  if (quote.surchargeable && quote.rate > 0) return `Card surcharge (${quote.rate}%)`
  if (quote.cardType === 'DEBIT') return 'Card surcharge (debit — none)'
  if (quote.cardType === 'PREPAID') return 'Card surcharge (prepaid — none)'
  if (quote.cardType === 'UNKNOWN') return 'Card surcharge (unknown card — none)'
  return 'Card surcharge'
}

export const NewPaymentPage = () => {
  const navigate = useNavigate()
  const { message } = App.useApp()
  const { merchant } = useMerchant()
  const [form] = Form.useForm<PaymentForm_Shape>()
  const [ submitting, setSubmitting ] = useState(false)
  const [ error, setError ] = useState<string>()
  const [ card, setCard ] = useState<Pick<SurchargeQuote, 'network' | 'cardType'>>()
  const [ quote, setQuote ] = useState<SurchargeQuote>()
  const [ quoteLoading, setQuoteLoading ] = useState(false)
  const [ quoteError, setQuoteError ] = useState<string>()
  const [ quoteAttempt, setQuoteAttempt ] = useState(0)

  const amount = Form.useWatch('amount', form) ?? 0
  const bin = binOf(Form.useWatch('cardNumber', form) ?? '')
  const precision = currencyFractionDigits(merchant.currency)
  const minAmount = 1 / 10 ** precision

  useEffect(() => {
    if (!bin) {
      setCard(undefined)
      setQuote(undefined)
      setQuoteError(undefined)
      setQuoteLoading(false)
      return
    }

    const quoteAmount = amount > 0 ? amount : 1
    let active = true
    setQuote(undefined)
    setQuoteError(undefined)
    setQuoteLoading(amount > 0)

    const timer = setTimeout(() => {
      quoteSurcharge(quoteAmount, bin)
        .then(q => {
          if (!active) return
          setCard({ network: q.network, cardType: q.cardType })
          if (amount > 0) {
            setQuote(q)
          }
        })
        .catch(e => {
          if (!active) return
          setCard(undefined)
          if (amount > 0) {
            setQuoteError(errorMessage(e))
          }
        })
        .finally(() => {
          if (active) setQuoteLoading(false)
        })
    }, 150)

    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [amount, bin, merchant.id, quoteAttempt])

  const canCharge = !quoteLoading && !quoteError && (!bin || !(amount > 0) || Boolean(quote))

  const onFinish = async (values: PaymentForm_Shape) => {
    const expiry = parseExpiry(values.expiry)!
    setSubmitting(true)
    setError(undefined)

    try {
      const payment = await createPayment({
        amount: values.amount,
        cardNumber: digitsOnly(values.cardNumber),
        expiryMonth: expiry.month,
        expiryYear: expiry.year,
        cvv: values.cvv,
        customerName: values.customerName?.trim() || undefined,
      })

      if (payment.status === 'APPROVED') {
        message.success(`Approved: ${formatMoney(payment.total, payment.currency)}`)
      } else {
        message.warning('The card was declined.')
      }
      navigate(`/payments/${payment.id}`)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSubmitting(false)
    }
  }

  return <>
    <header className='page-header'>
      <h1>New payment</h1>
    </header>

    <Row gutter={24}>
      <Col xs={24} md={14}>
        <Card>
          {error && <Alert type='error' showIcon message='Payment failed' description={error} style={{ marginBottom: 16 }} />}

          <Form form={form} layout='vertical' requiredMark='optional' onFinish={onFinish} disabled={submitting}>
            <Form.Item label={`Amount (${merchant.currency})`} name='amount' rules={[{ required: true, message: 'Enter an amount' }]}>
              <InputNumber min={minAmount} precision={precision} style={{ width: '100%' }} placeholder={precision === 0 ? '0' : '0.00'} />
            </Form.Item>

            <Form.Item
              label='Card number'
              name='cardNumber'
              normalize={formatCardNumber}
              extra={card && describeCard(card.network, card.cardType)}
              rules={[
                { required: true, message: 'Enter the card number' },
                {
                  validator: (_, value: string) => !value || isValidCardNumber(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error("That card number isn't valid")),
                },
              ]}
            >
              <Input inputMode='numeric' autoComplete='cc-number' placeholder='4111 1111 1111 1111' />
            </Form.Item>

            <Row gutter={16}>
              <Col span={12}>
                <Form.Item
                  label='Expiry'
                  name='expiry'
                  rules={[
                    { required: true, message: 'Enter the expiry date' },
                    {
                      validator: (_, value: string) => !value || parseExpiry(value)
                        ? Promise.resolve()
                        : Promise.reject(new Error('Use MM/YY')),
                    },
                  ]}
                >
                  <Input autoComplete='cc-exp' placeholder='MM/YY' maxLength={5} />
                </Form.Item>
              </Col>
              <Col span={12}>
                <Form.Item
                  label='CVV'
                  name='cvv'
                  rules={[
                    { required: true, message: 'Enter the CVV' },
                    { pattern: /^\d{3,4}$/, message: '3 or 4 digits' },
                  ]}
                >
                  <Input.Password inputMode='numeric' autoComplete='cc-csc' maxLength={4} />
                </Form.Item>
              </Col>
            </Row>

            <Form.Item label='Customer name' name='customerName'>
              <Input autoComplete='cc-name' maxLength={100} />
            </Form.Item>

            <Button type='primary' htmlType='submit' size='large' block loading={submitting} disabled={!canCharge}>
              {quote ? `Charge ${formatMoney(quote.total, merchant.currency)}` : 'Charge'}
            </Button>
          </Form>
        </Card>
      </Col>

      <Col xs={24} md={10}>
        <Card title='Summary'>
          {quoteError && (
            <Alert
              type='warning'
              showIcon
              message='Unable to calculate surcharge'
              description='The surcharge service could not be reached. Please try again before charging.'
              action={
                <Button size='small' onClick={() => setQuoteAttempt(n => n + 1)}>
                  Retry
                </Button>
              }
              style={{ marginBottom: 16 }}
            />
          )}
          <dl className='summary'>
            <dt>Amount</dt>
            <dd>{formatMoney(quote ? quote.amount : amount, merchant.currency)}</dd>
            <dt>{surchargeLabel(quote, merchant.surchargeRate)}</dt>
            <dd>
              {quoteLoading
                ? 'Calculating…'
                : quote
                  ? formatMoney(quote.surcharge, merchant.currency)
                  : amount > 0 && !bin
                    ? 'Enter card number'
                    : '—'}
            </dd>
            <dt className='summary-total'>Total</dt>
            <dd className='summary-total'>
              {quoteLoading
                ? 'Calculating…'
                : quote
                  ? formatMoney(quote.total, merchant.currency)
                  : amount > 0
                    ? '—'
                    : formatMoney(0, merchant.currency)}
            </dd>
          </dl>
        </Card>
      </Col>
    </Row>
  </>
}
