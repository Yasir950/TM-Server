package app.workchime.fullscreenintent

import android.app.NotificationManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Android 14+ only grants USE_FULL_SCREEN_INTENT by default to calling/alarm apps chosen by Play, so incoming calls
// on a locked phone can show as a heads-up notification instead of the full-screen ring. This lets JS check it and
// open the per-app setting.
class FullScreenIntentModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FullScreenIntent")

    Function("canUse") {
      if (Build.VERSION.SDK_INT < 34) return@Function true
      val ctx = appContext.reactContext ?: return@Function true
      ctx.getSystemService(NotificationManager::class.java)?.canUseFullScreenIntent() ?: true
    }

    Function("openSettings") {
      val ctx = appContext.reactContext ?: return@Function false
      val intent =
        if (Build.VERSION.SDK_INT >= 34)
          Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + ctx.packageName))
        else
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(intent)
      true
    }
  }
}
