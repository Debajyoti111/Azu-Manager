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
import org.json.JSONObject
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/**
 * Questline Plus through Google Play. There is no server: Play says what the signed-in Google
 * account owns, and signs it with the app's licence key, which is checked here.
 */
class Billing(private val ctx: Context) {
  class Price(val full: String, val levelReward: String?)

  /** `receipt` is what Play signed, with the signature, for the Windows app to check (docs/PLUS.md). */
  class Owned(val owned: Boolean, val pending: Boolean, val receipt: String?)

  /** `code` is stable: offline, unavailable, not_on_sale or store. */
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

  /** What Plus costs, as Play shows it to this person. */
  fun price(done: (Result<Price>) -> Unit) = connected(done) {
    onSale(done) { _, full, reward -> done(Result.success(Price(full.formattedPrice, reward?.formattedPrice))) }
  }

  fun owned(done: (Result<Owned>) -> Unit) = connected(done) {
    val params = QueryPurchasesParams.newBuilder().setProductType(ProductType.INAPP).build()
    client.queryPurchasesAsync(params) { r, all ->
      if (r.responseCode != BillingResponseCode.OK) return@queryPurchasesAsync done(Result.failure(failure(r)))
      // A refunded purchase is no longer in this list.
      val paid = all.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED && isGenuine(it) }
      paid.forEach(::acknowledge)
      val plus = paid.firstOrNull { PRODUCT in it.products }
      done(
        Result.success(
          Owned(
            owned = plus != null,
            pending = all.any { it.purchaseState == Purchase.PurchaseState.PENDING },
            receipt = plus?.let { JSONObject().put("data", it.originalJson).put("signature", it.signature).toString() },
          ),
        ),
      )
    }
  }

  /**
   * Resolves "bought", "pending" or "cancelled" when the person is done with the sheet. Someone who
   * was shown the level reward's price is never charged the full one instead.
   */
  fun buy(activity: Activity, levelReward: Boolean, done: (Result<String>) -> Unit) = connected(done) {
    onSale(done) { details, full, reward ->
      val offer = (if (levelReward) reward else full)
        ?: return@onSale done(Result.failure(Failure("not_on_sale", "the level reward is not on offer")))
      val product = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details)
      offer.offerToken?.let(product::setOfferToken)
      val params = BillingFlowParams.newBuilder().setProductDetailsParamsList(listOf(product.build())).build()
      show(activity, params, done)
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

  private fun <T> onSale(
    done: (Result<T>) -> Unit,
    then: (
      ProductDetails,
      full: ProductDetails.OneTimePurchaseOfferDetails,
      levelReward: ProductDetails.OneTimePurchaseOfferDetails?,
    ) -> Unit,
  ) {
    val product = QueryProductDetailsParams.Product.newBuilder()
      .setProductId(PRODUCT).setProductType(ProductType.INAPP).build()
    val params = QueryProductDetailsParams.newBuilder().setProductList(listOf(product)).build()
    client.queryProductDetailsAsync(params) { r, found ->
      val details = found.productDetailsList.firstOrNull()
      // Play lists every offer to everyone; an offer without an id is the plain price.
      val offers = details?.oneTimePurchaseOfferDetailsList.orEmpty()
      val full = offers.firstOrNull { it.offerId.isNullOrEmpty() } ?: details?.oneTimePurchaseOfferDetails
      when {
        r.responseCode != BillingResponseCode.OK -> done(Result.failure(failure(r)))
        details == null || full == null -> done(Result.failure(Failure("not_on_sale", "Plus is not on sale")))
        else -> then(details, full, offers.firstOrNull { it.offerId == LEVEL_REWARD })
      }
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
    private const val TAG = "QuestlineBilling"

    // Set in Play Console, where it can never change (docs/PLUS.md).
    private const val PRODUCT = "questline_plus_lifetime"

    // The discount offer on it for people who reached level 30.
    private const val LEVEL_REWARD = "level-30"
  }
}
