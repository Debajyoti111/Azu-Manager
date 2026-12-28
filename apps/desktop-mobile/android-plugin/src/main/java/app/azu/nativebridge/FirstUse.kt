package app.azu.nativebridge

import android.content.Context
import com.google.android.gms.auth.blockstore.Blockstore
import com.google.android.gms.auth.blockstore.RetrieveBytesRequest
import com.google.android.gms.auth.blockstore.StoreBytesData

/**
 * Keeps the time of the first use (UTC ms) in Google's Block Store, which can outlive the app: it
 * is still there after a reinstall when Google backup is on, and can move to a new phone. Only
 * this app, with the same signing key, can read it.
 */
class FirstUse(ctx: Context) {
  private val store = Blockstore.getClient(ctx)

  /** Null when nothing is kept. A failure is not the same: something may be kept. */
  fun recall(done: (Result<Long?>) -> Unit) {
    store.retrieveBytes(RetrieveBytesRequest.Builder().setKeys(listOf(KEY)).build())
      .addOnSuccessListener { found ->
        done(Result.success(found.blockstoreDataMap[KEY]?.bytes?.let { String(it, Charsets.UTF_8).toLongOrNull() }))
      }
      .addOnFailureListener { done(Result.failure(it)) }
  }

  /**
   * The copy in Google's cloud is made only when it is end-to-end encrypted (a screen lock is
   * set). The privacy policy and Google Play's data safety answers depend on that.
   */
  fun keep(time: Long, done: (Result<Unit>) -> Unit) {
    store.isEndToEndEncryptionAvailable
      .onSuccessTask { encrypted ->
        store.storeBytes(
          StoreBytesData.Builder()
            .setKey(KEY)
            .setBytes(time.toString().toByteArray(Charsets.UTF_8))
            .setShouldBackupToCloud(encrypted)
            .build(),
        )
      }
      .addOnSuccessListener { done(Result.success(Unit)) }
      .addOnFailureListener { done(Result.failure(it)) }
  }

  private companion object {
    // Never change it: what earlier versions kept would no longer be found.
    const val KEY = "first_use"
  }
}
