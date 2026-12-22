package systems.maintafox.mobile

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.os.Environment
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private companion object {
    const val CAMERA_FILE_KEPT_MS = 10 * 60 * 1000L
  }

  // The theme chosen in the app's Settings: "light", "dark", or "system" (follow the phone).
  private var barTheme = "system"

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // BYOD: no screenshots or recent-apps previews of work data (OWASP MASVS-PLATFORM).
    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
    // No password manager on the company sign-in: every Tauri app shares the web view origin
    // `tauri.localhost`, so a saved login would be offered to (and from) other apps, and a company
    // password would land in a personal account (phone walk 2026-12-04). The web view sits under
    // the decor view, so it is excluded with everything else from the autofill service.
    window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    // Back with nothing left to undo in the app sends the app to the background (like Home) instead
    // of closing it: closing ends the signed-in session, which lives in the engine's memory.
    // Registered before Tauri's own handler (added during `super.onCreate`), so it runs only when
    // Tauri hands Back on (its web view has no history left to go back to).
    onBackPressedDispatcher.addCallback(
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          moveTaskToBack(true)
        }
      },
    )
    super.onCreate(savedInstanceState)
    discardCameraFiles(0)
  }

  // The activity is not recreated when the phone changes theme: apply the bars again.
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applySystemBars()
  }

  // The status and navigation bars follow the app's theme, not only the phone's. With a theme
  // pinned in the app they are transparent over its own background, with icons that stay readable.
  private fun applySystemBars() {
    val style =
      when (barTheme) {
        "dark" -> SystemBarStyle.dark(Color.TRANSPARENT)
        "light" -> SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        else -> null
      }
    if (style == null) enableEdgeToEdge()
    else enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
  }

  // Called by the app's page (`lib/appearance.ts`); it can only choose between the three themes.
  private inner class SystemBars {
    @JavascriptInterface
    fun setTheme(theme: String) {
      runOnUiThread {
        barTheme = theme
        applySystemBars()
      }
    }
  }

  override fun onResume() {
    super.onResume()
    discardCameraFiles(CAMERA_FILE_KEPT_MS)
  }

  // The full-size file the camera writes for the web view is only read once, right away: the app
  // keeps its own reduced copy. What is older than that is removed, so none is left behind.
  private fun discardCameraFiles(olderThanMs: Long) {
    val limit = System.currentTimeMillis() - olderThanMs
    getExternalFilesDir(Environment.DIRECTORY_PICTURES)
      ?.listFiles()
      ?.filter { it.isFile && it.lastModified() <= limit }
      ?.forEach { it.delete() }
  }

  // The web view reports its HTML fields to the autofill service itself (virtual views), so the
  // exclusion is set on it too, not only on the decor view above it.
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    webView.addJavascriptInterface(SystemBars(), "MaintafoxBars")
  }
}
