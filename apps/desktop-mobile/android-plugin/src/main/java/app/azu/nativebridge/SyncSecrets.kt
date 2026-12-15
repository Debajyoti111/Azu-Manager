package app.azu.nativebridge

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Seals small secrets (the sync device key) with an AES-256-GCM key that never leaves the
 * Android Keystore (DESIGN.md §9.3.1). Output: 12-byte IV, then ciphertext and tag.
 */
object SyncSecrets {
  private const val ALIAS = "azu_sync_wrap"
  private const val STORE = "AndroidKeyStore"
  private const val MAX_SECRET = 4096

  private fun key(): SecretKey {
    val ks = KeyStore.getInstance(STORE).apply { load(null) }
    (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE)
    gen.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return gen.generateKey()
  }

  fun seal(plain: ByteArray): ByteArray {
    require(plain.size in 1..MAX_SECRET) { "secret size" }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.ENCRYPT_MODE, key())
    return c.iv + c.doFinal(plain)
  }

  fun open(sealed: ByteArray): ByteArray {
    require(sealed.size in 29..MAX_SECRET + 28) { "sealed size" }
    val c = Cipher.getInstance("AES/GCM/NoPadding")
    c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
    return c.doFinal(sealed, 12, sealed.size - 12)
  }

  fun toHex(b: ByteArray): String = b.joinToString("") { "%02x".format(it) }

  fun fromHex(s: String): ByteArray {
    require(s.length % 2 == 0 && s.length <= 2 * (MAX_SECRET + 28)) { "hex length" }
    return ByteArray(s.length / 2) { i -> s.substring(2 * i, 2 * i + 2).toInt(16).toByte() }
  }
}
