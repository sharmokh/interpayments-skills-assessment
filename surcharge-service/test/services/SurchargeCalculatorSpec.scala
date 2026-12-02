package services

import models.{CardInfo, CardType}
import org.scalatestplus.play.PlaySpec

class SurchargeCalculatorSpec extends PlaySpec {

  "SurchargeCalculator.surcharge" should {

    "apply the rate as a percent" in {
      SurchargeCalculator.surcharge(BigDecimal("100.00"), BigDecimal("3.0")) mustBe BigDecimal("3.00")
      SurchargeCalculator.surcharge(BigDecimal("80.00"), BigDecimal("2.5")) mustBe BigDecimal("2.00")
    }

    "round half up to the cent for USD" in {
      SurchargeCalculator.surcharge(BigDecimal("12.34"), BigDecimal("3.0")) mustBe BigDecimal("0.37")
      SurchargeCalculator.surcharge(BigDecimal("49.99"), BigDecimal("2.5")) mustBe BigDecimal("1.25")
      SurchargeCalculator.surcharge(BigDecimal("19.99"), BigDecimal("3.0")) mustBe BigDecimal("0.60")
      SurchargeCalculator.surcharge(BigDecimal("185.00"), BigDecimal("2.5")) mustBe BigDecimal("4.63")
    }

    "round half up to whole yen for JPY" in {
      SurchargeCalculator.surcharge(BigDecimal("17415"), BigDecimal("3.0"), "JPY") mustBe BigDecimal("522")
      SurchargeCalculator.surcharge(BigDecimal("150"), BigDecimal("3.0"), "JPY") mustBe BigDecimal("5")
    }

    "be zero at a zero rate" in {
      SurchargeCalculator.surcharge(BigDecimal("250.00"), BigDecimal("0.0")) mustBe BigDecimal("0.00")
    }

    "compute exact totals without floating-point drift" in {
      SurchargeCalculator.total(BigDecimal("621.81"), BigDecimal("18.65"), "USD") mustBe BigDecimal("640.46")
    }
  }

  "SurchargeRules.isSurchargeable" should {

    "allow credit cards only" in {
      SurchargeRules.isSurchargeable(CardInfo("VISA", CardType.Credit, "US")) mustBe true
      SurchargeRules.isSurchargeable(CardInfo("VISA", CardType.Debit, "US")) mustBe false
      SurchargeRules.isSurchargeable(CardInfo("VISA", CardType.Prepaid, "US")) mustBe false
      SurchargeRules.isSurchargeable(CardInfo.Unknown) mustBe false
    }
  }
}
