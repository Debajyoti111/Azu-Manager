package app.azu.nativebridge

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Full-screen camera that returns the first Azu sync QR it sees. ML Kit's bundled model runs
 * on the device, so scanning needs no Play services download and no internet.
 * Other QR codes are ignored, not returned: Rust parses the text again anyway.
 */
class QrScanActivity : AppCompatActivity() {
  private val done = AtomicBoolean(false)
  private val analyzer = Executors.newSingleThreadExecutor()
  private var scanner: BarcodeScanner? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Made here, not as a field: a scanner that cannot start must cancel the scan, never crash.
    val scanner = try {
      BarcodeScanning.getClient(
        BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build(),
      )
    } catch (e: Exception) {
      finishWith(null)
      return
    }
    this.scanner = scanner
    val preview = PreviewView(this)
    setContentView(FrameLayout(this).apply { addView(preview) })
    val future = ProcessCameraProvider.getInstance(this)
    future.addListener({
      val provider = try {
        future.get()
      } catch (e: Exception) {
        finishWith(null)
        return@addListener
      }
      val p = Preview.Builder().build().also { it.surfaceProvider = preview.surfaceProvider }
      val analysis = ImageAnalysis.Builder()
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
      analysis.setAnalyzer(analyzer) { proxy ->
        val media = proxy.image
        if (media == null || done.get()) {
          proxy.close()
          return@setAnalyzer
        }
        try {
          scanner.process(InputImage.fromMediaImage(media, proxy.imageInfo.rotationDegrees))
            .addOnSuccessListener { codes ->
              codes.firstNotNullOfOrNull { it.rawValue?.takeIf { v -> v.startsWith(PREFIX) && v.length <= MAX_TEXT } }
                ?.let { finishWith(it) }
            }
            .addOnCompleteListener { proxy.close() }
        } catch (e: Exception) {
          // An exception on the analyzer thread would kill the app; skip this frame instead.
          proxy.close()
        }
      }
      try {
        provider.unbindAll()
        provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, p, analysis)
      } catch (e: Exception) {
        finishWith(null)
      }
    }, ContextCompat.getMainExecutor(this))
  }

  private fun finishWith(text: String?) {
    if (!done.compareAndSet(false, true)) return
    runOnUiThread {
      if (text == null) setResult(Activity.RESULT_CANCELED)
      else setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_TEXT, text))
      finish()
    }
  }

  override fun onDestroy() {
    super.onDestroy()
    scanner?.close()
    analyzer.shutdown()
  }

  companion object {
    const val EXTRA_TEXT = "text"
    private const val PREFIX = "azu-sync:1;"
    private const val MAX_TEXT = 512
  }
}
