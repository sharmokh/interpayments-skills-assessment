package services

import models.MerchantConfig
import play.api.Configuration
import play.api.inject.ApplicationLifecycle
import services.onboarding.OnboardingClient

import java.util.concurrent.{ConcurrentHashMap, Executors, ThreadFactory, TimeUnit}
import jakarta.inject._
import scala.concurrent.{ExecutionContext, Future}
import scala.util.Failure

@Singleton
class MerchantDirectory @Inject()(
  onboarding: OnboardingClient,
  config: Configuration,
  lifecycle: ApplicationLifecycle
)(implicit ec: ExecutionContext) {

  private case class CacheEntry(future: Future[Option[MerchantConfig]], expiresAtNanos: Long)

  private val ttlNanos: Long = TimeUnit.SECONDS.toNanos(
    config.getOptional[Long]("surcharge.merchants.cacheTtlSeconds").getOrElse(60L)
  )

  private val blockingExecutor = Executors.newFixedThreadPool(8, new ThreadFactory {
    override def newThread(r: Runnable): Thread = {
      val t = new Thread(r, "merchant-onboarding-io")
      t.setDaemon(true)
      t
    }
  })
  private val blockingEc: ExecutionContext = ExecutionContext.fromExecutorService(blockingExecutor)

  lifecycle.addStopHook(() => Future.successful(blockingExecutor.shutdown()))

  private val cache = new ConcurrentHashMap[String, CacheEntry]()

  def find(merchantId: String): Future[Option[MerchantConfig]] = {
    val now = System.nanoTime()
    val existing = cache.get(merchantId)
    if (existing != null && now < existing.expiresAtNanos) {
      existing.future
    } else {
      var created: CacheEntry = null
      val entry = cache.compute(merchantId, (_, current) => {
        if (current != null && now < current.expiresAtNanos) {
          current
        } else {
          val f = Future(onboarding.fetchMerchant(merchantId))(blockingEc)
          created = CacheEntry(f, now + ttlNanos)
          created
        }
      })
      if (created != null) {
        created.future.onComplete {
          case Failure(_) => cache.remove(merchantId, created)
          case _ => ()
        }(ec)
      }
      entry.future
    }
  }
}
