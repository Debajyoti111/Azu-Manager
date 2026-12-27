package app.azu.nativebridge

import android.app.Activity
import android.content.Context
import android.util.Log
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClient.BillingResponseCode
import com.android.billingclient.api.BillingClient.ProductType
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.ConsumeParams
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams

/**
 * Optional tips through Google Play. They unlock nothing, so nothing is kept or checked here: each
 * one is consumed as soon as it is paid, which confirms it to Google and lets it be given again.
 */
class Tips(private val ctx: Context) {
  /** `price` as Play shows it to this person, in their currency. */
  class Tip(val id: String, val price: String)

  /** `code` is stable: offline, unavailable or store. */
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

  /** The tips on sale, smallest first; empty while Play Console has none. */
  fun list(done: (Result<List<Tip>>) -> Unit) = connected(done) {
    consumePaid()
    products(done) { found ->
      done(Result.success(found.mapNotNull { p -> p.oneTimePurchaseOfferDetails?.let { Tip(p.productId, it.formattedPrice) } }))
    }
  }

  /** Resolves "given", "pending" or "cancelled" when the person is done with Play's payment sheet. */
  fun give(activity: Activity, id: String, done: (Result<String>) -> Unit) = connected(done) {
    products(done) { found ->
      val details = found.firstOrNull { it.productId == id }
        ?: return@products done(Result.failure(Failure("store", "this tip is not on sale")))
      val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details)
      details.oneTimePurchaseOfferDetails?.offerToken?.let(product::setOfferToken)
      show(activity, BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(product.build())).build(), done)
    }
  }

  private fun show(activity: Activity, params: BillingFlowParams, done: (Result<String>) -> Unit) {
    activity.runOnUiThread {
      // A sheet whose answer never came must not block the next one.
      finish(Result.success("cancelled"))
      synchronized(lock) { buying = done }
      val shown = client.launchBillingFlow(activity, params)
      if (shown.responseCode != BillingResponseCode.OK) onBought(shown, emptyList())
    }
  }

  private fun onBought(result: BillingResult, purchases: List<Purchase>) {
    purchases.forEach(::consume)
    // An earlier tip that was never consumed blocks the next one: clear it, so trying again works.
    if (result.responseCode == BillingResponseCode.ITEM_ALREADY_OWNED) consumePaid()
    finish(
      when (result.responseCode) {
        BillingResponseCode.OK ->
          Result.success(
            if (purchases.any { it.purchaseState == Purchase.PurchaseState.PURCHASED }) "given" else "pending",
          )
        BillingResponseCode.USER_CANCELED -> Result.success("cancelled")
        else -> Result.failure(failure(result))
      },
    )
  }

  private fun finish(outcome: Result<String>) {
    val done = synchronized(lock) { buying.also { buying = null } }
    done?.invoke(outcome)
  }

  /** Tips that were paid while the app was closed, or whose consumption failed. */
  private fun consumePaid() {
    val params = QueryPurchasesParams.newBuilder().setProductType(ProductType.INAPP).build()
    client.queryPurchasesAsync(params) { r, all ->
      if (r.responseCode == BillingResponseCode.OK) all.forEach(::consume)
    }
  }

  /** Google refunds a purchase that is not consumed in three days. Tried again at each `list`. */
  private fun consume(p: Purchase) {
    if (p.purchaseState != Purchase.PurchaseState.PURCHASED || p.products.none { it in PRODUCTS }) return
    val params = ConsumeParams.newBuilder().setPurchaseToken(p.purchaseToken).build()
    client.consumeAsync(params) { r, _ ->
      if (r.responseCode != BillingResponseCode.OK) Log.w(TAG, "tip not consumed: ${r.debugMessage}")
    }
  }

  private fun <T> products(done: (Result<T>) -> Unit, then: (List<ProductDetails>) -> Unit) {
    val wanted = PRODUCTS.map {
      QueryProductDetailsParams.Product.newBuilder().setProductId(it).setProductType(ProductType.INAPP).build()
    }
    client.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(wanted).build()) { r, found ->
      if (r.responseCode != BillingResponseCode.OK) return@queryProductDetailsAsync done(Result.failure(failure(r)))
      then(found.productDetailsList.sortedBy { PRODUCTS.indexOf(it.productId) })
    }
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
    private const val TAG = "QuestlineTips"

    // Set in Play Console, where an id can never change (docs/GOOGLE_PLAY.md).
    private val PRODUCTS = listOf("questline_tip_1", "questline_tip_5", "questline_tip_10")
  }
}
