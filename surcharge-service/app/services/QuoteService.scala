package services

import models.{CardInfo, Quote, QuoteError, QuoteRequest}

import jakarta.inject._
import scala.concurrent.{ExecutionContext, Future}
import scala.math.BigDecimal.RoundingMode

@Singleton
class QuoteService @Inject()(merchants: MerchantDirectory, bins: BinTable)(implicit ec: ExecutionContext) {

  def quote(request: QuoteRequest): Future[Either[QuoteError, Quote]] = {
    if (request.amount <= 0) {
      Future.successful(Left(QuoteError.InvalidAmount))
    } else {
      merchants.find(request.merchantId).map {
        case None => Left(QuoteError.UnknownMerchant)
        case Some(merchant) =>
          val card = bins.lookup(request.bin).getOrElse(CardInfo.Unknown)
          val surchargeable = merchant.surchargeEnabled && SurchargeRules.isSurchargeable(card)
          val rate = if (surchargeable) merchant.surchargeRate else BigDecimal(0)
          val scale = SurchargeCalculator.scaleFor(merchant.currency)
          val amount = request.amount.setScale(scale, RoundingMode.HALF_UP)
          val surcharge = if (surchargeable) SurchargeCalculator.surcharge(amount, rate, merchant.currency) else BigDecimal(0).setScale(scale)
          val total = SurchargeCalculator.total(amount, surcharge, merchant.currency)

          Right(Quote(
            merchantId = merchant.merchantId,
            currency = merchant.currency,
            network = card.network,
            cardType = card.cardType,
            surchargeable = surchargeable,
            rate = rate,
            amount = amount,
            surcharge = surcharge,
            total = total
          ))
      }
    }
  }
}
