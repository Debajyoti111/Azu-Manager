package app.azu.nativebridge

import android.app.Activity
import android.content.Context
import android.util.Base64
import android.util.Log
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * Questline Plus through Google Play. There is no server: Play says what the signed-in Google
 * account owns, and signs it with the app's licence key, which is checked here.
 */
class Billing(private val ctx: Context) {
  /** A plan as Play sells it here. `token` picks it again when buying. */
  class Offer(
    val plan: String,
    val price: String,
    val micros: Long,
    val currency: String,
    val renews: Boolean,
    val details: ProductDetails,
    val token: String?,
  )

  class Owned(val lifetime: Boolean, val subscribed: Boolean, val renews: Boolean, val pending: Boolean)

  /** `code` is stable: offline, unavailable, cancelled or store. */
  class Failure(val code: String, message: String) : Exception(message)

  private val lock = Any()
  private val waiting = mutableListOf<(BillingResult) -> Unit>()

  /** The payment sheet that is open. One at a time. */
  private var buying: ((Result<String>) -> Unit)? = null

  private val client: BillingClient = BillingClient.newBuilder(ctx)
    .setListener { result, purchases -> onBought(result, purchases.orEmpty()) }
    .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
    .enableAutoServiceReconnection()
    .build()

  fun offers(done: (Result<List<Offer>>) -> Unit) = connected(done) {
    details(ProductType.SUBS, SUBSCRIPTION, done) { sub ->
      details(ProductType.INAPP, LIFETIME, done) { once ->
        done(Result.success(plans(sub) + listOfNotNull(once?.let(::lifetime))))
      }
    }
  }

  fun owned(done: (Result<Owned>) -> Unit) = connected(done) {
    purchases(ProductType.SUBS, done) { subs ->
      purchases(ProductType.INAPP, done) { once ->
        val all = subs + once
        val paid = all.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED && isGenuine(it) }
        paid.forEach(::acknowledge)
        val sub = paid.firstOrNull { SUBSCRIPTION in it.products }
        done(
          Result.success(
            Owned(
              lifetime = paid.any { LIFETIME in it.products },
              subscribed = sub != null,
              renews = sub?.isAutoRenewing == true,
              pending = all.any { it.purchaseState == Purchase.PurchaseState.PENDING },
            ),
          ),
        )
      }
    }
  }

  /** Resolves "bought", "pending" or "cancelled" when the person is done with the sheet. */
  fun buy(activity: Activity, plan: String, done: (Result<String>) -> Unit) = offers { found ->
    val offer = found.getOrElse { return@offers done(Result.failure(it)) }.firstOrNull { it.plan == plan }
      ?: return@offers done(Result.failure(Failure("store", "this plan is not on sale")))
    val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(offer.details)
    offer.token?.let(product::setOfferToken)
    val params = BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(product.build())).build()
    activity.runOnUiThread {
      // A sheet whose answer never came must not block the next one.
      finish(Result.success("cancelled"))
      synchronized(lock) { buying = done }
      val shown = client.launchBillingFlow(activity, params)
      if (shown.responseCode != BillingResponseCode.OK) onBought(shown, emptyList())
    }
  }

  private fun onBought(result: BillingResult, purchases: List<Purchase>) {
    purchases
      .filter { it.purchaseState == Purchase.PurchaseState.PURCHASED && isGenuine(it) }
      .forEach(::acknowledge)
    finish(
      when (result.responseCode) {
        BillingResponseCode.OK ->
          Result.success(
            if (purchases.any { it.purchaseState == Purchase.PurchaseState.PURCHASED }) "bought" else "pending",
          )
        // Bought before, perhaps on another device.
        BillingResponseCode.ITEM_ALREADY_OWNED -> Result.success("bought")
        BillingResponseCode.USER_CANCELED -> Result.success("cancelled")
        else -> Result.failure(failure(result))
      },
    )
  }

  private fun finish(outcome: Result<String>) {
    val done = synchronized(lock) { buying.also { buying = null } }
    done?.invoke(outcome)
  }

  private fun plans(sub: ProductDetails?): List<Offer> =
    sub?.subscriptionOfferDetails.orEmpty().mapNotNull { o ->
      // Without an offer id it is the plan itself, not a discount on it.
      if (o.offerId != null || o.basePlanId !in PLANS) return@mapNotNull null
      val phase = o.pricingPhases.pricingPhaseList.lastOrNull() ?: return@mapNotNull null
      Offer(
        plan = o.basePlanId,
        price = phase.formattedPrice,
        micros = phase.priceAmountMicros,
        currency = phase.priceCurrencyCode,
        renews = phase.recurrenceMode == ProductDetails.RecurrenceMode.INFINITE_RECURRING,
        details = sub!!,
        token = o.offerToken,
      )
    }

  private fun lifetime(once: ProductDetails): Offer? =
    once.oneTimePurchaseOfferDetails?.let { o ->
      Offer("lifetime", o.formattedPrice, o.priceAmountMicros, o.priceCurrencyCode, false, once, o.offerToken)
    }

  /** Google refunds a purchase that is not acknowledged in three days. Tried again at each start. */
  private fun acknowledge(p: Purchase) {
    if (p.isAcknowledged) return
    val params = AcknowledgePurchaseParams.newBuilder().setPurchaseToken(p.purchaseToken).build()
    client.acknowledgePurchase(params) { r ->
      if (r.responseCode != BillingResponseCode.OK) Log.w(TAG, "purchase not acknowledged: ${r.debugMessage}")
    }
  }

  private fun isGenuine(p: Purchase): Boolean {
    val genuine = p.packageName == ctx.packageName && signedByPlay(p.originalJson, p.signature)
    if (!genuine) Log.w(TAG, "a purchase was ignored: its signature does not match the licence key")
    return genuine
  }

  private fun signedByPlay(json: String, signature: String): Boolean = try {
    val key = X509EncodedKeySpec(Base64.decode(BuildConfig.PLAY_LICENSE_KEY, Base64.DEFAULT))
    // Play signs purchases with SHA-1; there is no other choice.
    Signature.getInstance("SHA1withRSA").run {
      initVerify(KeyFactory.getInstance("RSA").generatePublic(key))
      update(json.toByteArray())
      verify(Base64.decode(signature, Base64.DEFAULT))
    }
  } catch (e: Exception) {
    false
  }

  private fun <T> details(
    type: String,
    id: String,
    done: (Result<T>) -> Unit,
    then: (ProductDetails?) -> Unit,
  ) {
    val product = QueryProductDetailsParams.Product.newBuilder().setProductId(id).setProductType(type).build()
    val params = QueryProductDetailsParams.newBuilder().setProductList(listOf(product)).build()
    client.queryProductDetailsAsync(params) { r, found ->
      if (r.responseCode == BillingResponseCode.OK) then(found.productDetailsList.firstOrNull())
      else done(Result.failure(failure(r)))
    }
  }

  private fun <T> purchases(type: String, done: (Result<T>) -> Unit, then: (List<Purchase>) -> Unit) =
    client.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(type).build()) { r, list ->
      if (r.responseCode == BillingResponseCode.OK) then(list) else done(Result.failure(failure(r)))
    }

  /** Runs `work` once Play answers. Calls made while it connects share one connection. */
  private fun <T> connected(done: (Result<T>) -> Unit, work: () -> Unit) {
    if (client.isReady) return work()
    val first = synchronized(lock) {
      waiting += { r -> if (r.responseCode == BillingResponseCode.OK) work() else done(Result.failure(failure(r))) }
      waiting.size == 1
    }
    if (!first) return
    client.startConnection(object : BillingClientStateListener {
      override fun onBillingSetupFinished(result: BillingResult) = release(result)

      override fun onBillingServiceDisconnected() = release(
        BillingResult.newBuilder().setResponseCode(BillingResponseCode.SERVICE_DISCONNECTED).build(),
      )
    })
  }

  private fun release(result: BillingResult) {
    val ready = synchronized(lock) { waiting.toList().also { waiting.clear() } }
    ready.forEach { it(result) }
  }

  private fun failure(r: BillingResult): Failure {
    val code = when (r.responseCode) {
      BillingResponseCode.SERVICE_UNAVAILABLE,
      BillingResponseCode.SERVICE_DISCONNECTED,
      BillingResponseCode.NETWORK_ERROR,
      -> "offline"
      BillingResponseCode.BILLING_UNAVAILABLE -> "unavailable"
      else -> "store"
    }
    return Failure(code, "Google Play answered ${r.responseCode}: ${r.debugMessage}")
  }

  companion object {
    private const val TAG = "QuestlineBilling"

    // These names are set in Play Console and can never change there (docs/PLUS.md).
    const val SUBSCRIPTION = "questline_plus"
    const val LIFETIME = "questline_plus_lifetime"
    private val PLANS = setOf("monthly", "quarterly")
  }
}
