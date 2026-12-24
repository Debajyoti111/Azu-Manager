package app.azu.nativebridge

import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.MlKitException
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognition
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModel
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognitionModelIdentifier
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizer
import com.google.mlkit.vision.digitalink.recognition.DigitalInkRecognizerOptions
import com.google.mlkit.vision.digitalink.recognition.Ink
import com.google.mlkit.vision.digitalink.recognition.RecognitionContext
import com.google.mlkit.vision.digitalink.recognition.WritingArea

/**
 * Handwriting to text with ML Kit, on the device: only the language model is downloaded, what
 * is written never leaves the device.
 */
internal object Handwriting {
  private const val MAX_LINES = 200
  private const val MAX_POINTS = 100_000

  /** The recognizer of the last language, kept because loading its model takes a moment. */
  private var open: Pair<String, DigitalInkRecognizer>? = null

  /** Downloads the language's model unless it is there. */
  fun prepare(language: String): Task<Void> =
    RemoteModelManager.getInstance().download(model(language), DownloadConditions.Builder().build())

  /**
   * The best reading of each line. A line is its strokes, each as x and y in turn.
   * Throws IllegalArgumentException for a shape the app never sends.
   */
  fun read(lines: List<List<List<Float>>>, language: String): Task<List<String>> {
    require(lines.size <= MAX_LINES && lines.sumOf { l -> l.sumOf { it.size } } <= MAX_POINTS * 2) {
      "too much writing at once"
    }
    val recognizer = recognizer(language)
    val tasks = lines.map { line ->
      val points = line.flatten()
      require(points.isNotEmpty() && line.all { it.size % 2 == 0 }) { "a line needs whole points" }
      val left = points.filterIndexed { i, _ -> i % 2 == 0 }.min()
      val right = points.filterIndexed { i, _ -> i % 2 == 0 }.max()
      val top = points.filterIndexed { i, _ -> i % 2 == 1 }.min()
      val bottom = points.filterIndexed { i, _ -> i % 2 == 1 }.max()
      val ink = Ink.builder()
      for (stroke in line) {
        if (stroke.isEmpty()) continue
        val s = Ink.Stroke.builder()
        for (i in stroke.indices step 2) s.addPoint(Ink.Point.create(stroke[i] - left, stroke[i + 1] - top))
        ink.addStroke(s.build())
      }
      // The size of the line tells an "o" from an "O".
      val context = RecognitionContext.builder()
        .setPreContext("")
        .setWritingArea(WritingArea(maxOf(1f, right - left), maxOf(1f, bottom - top)))
        .build()
      recognizer.recognize(ink.build(), context)
    }
    return Tasks.whenAll(tasks).continueWith { all ->
      all.exception?.let { throw it }
      tasks.map { it.result.candidates.firstOrNull()?.text ?: "" }
    }
  }

  private fun recognizer(language: String): DigitalInkRecognizer {
    open?.let { (tag, known) -> if (tag == language) return known else known.close() }
    val made = DigitalInkRecognition.getClient(DigitalInkRecognizerOptions.builder(model(language)).build())
    open = language to made
    return made
  }

  /** The nearest model: the exact tag, else its language alone, else English. */
  private fun model(language: String): DigitalInkRecognitionModel {
    val id = sequenceOf(language, language.substringBefore('-'), "en-US").firstNotNullOf(::identifier)
    return DigitalInkRecognitionModel.builder(id).build()
  }

  private fun identifier(tag: String): DigitalInkRecognitionModelIdentifier? =
    try {
      DigitalInkRecognitionModelIdentifier.fromLanguageTag(tag)
    } catch (e: MlKitException) {
      null
    }
}
