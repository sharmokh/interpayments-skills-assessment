package services

import models.{CardInfo, CardType}

import java.util.Currency
import scala.math.BigDecimal.RoundingMode
import scala.util.Try

object SurchargeRules {

  def isSurchargeable(card: CardInfo): Boolean = card.cardType == CardType.Credit
}

object SurchargeCalculator {

  def scaleFor(currency: String): Int =
    Try(Currency.getInstance(currency.toUpperCase).getDefaultFractionDigits)
      .filter(_ >= 0)
      .getOrElse(2)

  def surcharge(amount: BigDecimal, ratePercent: BigDecimal, currency: String = "USD"): BigDecimal = {
    val scale = scaleFor(currency)
    (amount * ratePercent / BigDecimal(100)).setScale(scale, RoundingMode.HALF_UP)
  }

  def total(amount: BigDecimal, surcharge: BigDecimal, currency: String = "USD"): BigDecimal = {
    val scale = scaleFor(currency)
    (amount + surcharge).setScale(scale, RoundingMode.HALF_UP)
  }
}
