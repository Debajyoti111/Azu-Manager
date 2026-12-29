package com.azulul.azu

import android.content.Context
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat

/** What is on screen before the page is: a colour, and Android's own start screen in it. */
private class Opening(val ground: Int, val startScreen: Int)

/** By style and, when the app has a theme of its own, that theme (src/adapters/opening.ts). */
private val OPENINGS = mapOf(
  "handheld" to Opening(R.color.opening_handheld, R.style.Opening_handheld),
  "handheld-light" to Opening(R.color.opening_handheld_light, R.style.Opening_handheld_light),
  "handheld-dark" to Opening(R.color.opening_handheld_dark, R.style.Opening_handheld_dark),
  "line" to Opening(R.color.opening_line, R.style.Opening_line),
  "line-light" to Opening(R.color.opening_line_light, R.style.Opening_line_light),
  "line-dark" to Opening(R.color.opening_line_dark, R.style.Opening_line_dark),
  "paper" to Opening(R.color.opening_paper, R.style.Opening_paper),
  "paper-light" to Opening(R.color.opening_paper_light, R.style.Opening_paper_light),
  "paper-dark" to Opening(R.color.opening_paper_dark, R.style.Opening_paper_dark),
  "neon" to Opening(R.color.opening_neon, R.style.Opening_neon),
  "neon-light" to Opening(R.color.opening_neon_light, R.style.Opening_neon_light),
  "neon-dark" to Opening(R.color.opening_neon_dark, R.style.Opening_neon_dark),
  "minimal" to Opening(R.color.opening_minimal, R.style.Opening_minimal),
  "minimal-light" to Opening(R.color.opening_minimal_light, R.style.Opening_minimal_light),
  "minimal-dark" to Opening(R.color.opening_minimal_dark, R.style.Opening_minimal_dark),
)

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    window.setBackgroundDrawable(ColorDrawable(ground()))
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Before its first picture it shows a dark colour of its own, so the window shows through it
    // until AzuNativePlugin.setBarStyle finds the page drawn. The timer is for a page that never is.
    // Not quite 0, because Android doesn't draw a view at 0 at all.
    webView.alpha = 0.01f
    webView.postDelayed({ webView.alpha = 1f }, 3000)
  }

  /** Android keeps the start screen it is given here for the next start. */
  override fun onPause() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      splashScreen.setSplashScreenTheme(opening().startScreen)
    }
    super.onPause()
  }

  private fun ground(): Int = ContextCompat.getColor(this, opening().ground)

  /** AzuNativePlugin.setBarStyle keeps the name. */
  private fun opening(): Opening {
    val kept = getSharedPreferences("azu_native", Context.MODE_PRIVATE).getString("opening", null)
    return OPENINGS[kept] ?: OPENINGS.getValue("handheld")
  }
}
