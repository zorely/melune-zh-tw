package com.xhd2005.puretone.plugins

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.LinkedHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native in-app WebView login bridge (`ctx.auth.openWebLogin`) for MIYIN official music-source plugins.
 *
 * Security & Compliance:
 * - Strictly allows HTTPS URLs on official music-source domains ONLY (Qishui/Douyin, NetEase 163, QQ/WeChat).
 * - Displays the genuine official login page inside a visible modal Dialog WebView so the USER directly
 *   completes any login, SMS, QR, or interactive security verification (never automates or bypasses verification).
 * - Reads HttpOnly & standard session cookies via Android's native CookieManager, automatically closes the modal
 *   once required session cookies appear, and returns the verified cookie header to the plugin.
 */
@CapacitorPlugin(name = "EchoWebAuth")
class EchoWebAuthPlugin : Plugin() {

    companion object {
        private const val DEFAULT_TIMEOUT_MS = 300_000L
        private const val POLL_INTERVAL_MS = 750L
        private const val SETTLE_DELAY_MS = 650L

        private val ALLOWED_HOST_SUFFIXES = listOf(
            "qishui.com",
            "douyin.com",
            "iesdouyin.com",
            "bytedance.com",
            "163.com",
            "qq.com",
            "gtimg.cn",
        )

        private val INVALID_COOKIE_VALUES = setOf("", "null", "undefined", "deleted", "none")

        fun isAllowedAuthUrl(rawUrl: String): Boolean {
            val trimmed = rawUrl.trim()
            if (trimmed.isEmpty()) return false
            val uri = try {
                Uri.parse(trimmed)
            } catch (_: Exception) {
                return false
            }
            if (!"https".equals(uri.scheme, ignoreCase = true)) return false
            val host = (uri.host ?: "").lowercase()
            if (host.isEmpty()) return false
            return ALLOWED_HOST_SUFFIXES.any { suffix ->
                host == suffix || host.endsWith(".$suffix")
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var activeDialog: Dialog? = null
    private var activeWebView: WebView? = null
    private var activePollRunnable: Runnable? = null
    private var activeTimeoutRunnable: Runnable? = null
    private var activeCall: PluginCall? = null

    @PluginMethod
    fun openWebLogin(call: PluginCall) {
        val targetUrl = call.getString("url", "")?.trim().orEmpty()
        if (!isAllowedAuthUrl(targetUrl)) {
            call.resolve(
                JSObject()
                    .put("ok", false)
                    .put("cancelled", false)
                    .put("cookie", "")
                    .put("cookies", JSObject())
                    .put("error", "目標登入地址不在官方音源白名單域名內，已攔截"),
            )
            return
        }

        val title = call.getString("title", "官方網頁授權登入")?.trim().orEmpty().ifEmpty { "官方網頁授權登入" }
        val userAgent = call.getString("userAgent", "")?.trim().orEmpty()
        val clearExisting = call.getBoolean("clearExistingCookies", true) ?: true
        val timeoutMs = (call.getInt("timeoutMs") ?: DEFAULT_TIMEOUT_MS.toInt()).toLong().coerceIn(30_000L, 600_000L)

        val cookieUrls = mutableListOf<String>()
        val rawCookieUrls = call.getArray("cookieUrls")
        if (rawCookieUrls != null) {
            for (i in 0 until rawCookieUrls.length()) {
                val u = rawCookieUrls.optString(i, "").trim()
                if (isAllowedAuthUrl(u) && !cookieUrls.contains(u)) {
                    cookieUrls.add(u)
                }
            }
        }
        if (!cookieUrls.contains(targetUrl)) {
            cookieUrls.add(0, targetUrl)
        }

        val requiredGroups = mutableListOf<List<String>>()
        val rawGroups = call.getArray("requiredCookieGroups")
        if (rawGroups != null) {
            for (i in 0 until rawGroups.length()) {
                val arr = rawGroups.optJSONArray(i) ?: continue
                val group = mutableListOf<String>()
                for (j in 0 until arr.length()) {
                    val name = arr.optString(j, "").trim()
                    if (name.isNotEmpty()) group.add(name)
                }
                if (group.isNotEmpty()) requiredGroups.add(group)
            }
        }
        if (requiredGroups.isEmpty()) {
            call.resolve(
                JSObject()
                    .put("ok", false)
                    .put("cancelled", false)
                    .put("cookie", "")
                    .put("cookies", JSObject())
                    .put("error", "未指定登入檢測憑證欄位"),
            )
            return
        }

        val act = activity
        if (act == null || act.isFinishing || act.isDestroyed) {
            call.resolve(
                JSObject()
                    .put("ok", false)
                    .put("cancelled", false)
                    .put("cookie", "")
                    .put("cookies", JSObject())
                    .put("error", "當前頁面不可用，無法開啟登入視窗"),
            )
            return
        }

        mainHandler.post {
            dismissActiveSession(cancelled = true, error = null)
            showWebAuthDialog(
                call = call,
                targetUrl = targetUrl,
                title = title,
                userAgent = userAgent,
                cookieUrls = cookieUrls,
                requiredGroups = requiredGroups,
                clearExisting = clearExisting,
                timeoutMs = timeoutMs,
            )
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWebAuthDialog(
        call: PluginCall,
        targetUrl: String,
        title: String,
        userAgent: String,
        cookieUrls: List<String>,
        requiredGroups: List<List<String>>,
        clearExisting: Boolean,
        timeoutMs: Long,
    ) {
        val act = activity ?: return
        activeCall = call
        val finished = AtomicBoolean(false)
        val settleScheduled = AtomicBoolean(false)

        val isDark =
            (act.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val bgSurface = if (isDark) Color.parseColor("#111216") else Color.parseColor("#FFFFFF")
        val barSurface = if (isDark) Color.parseColor("#181A20") else Color.parseColor("#F7F8FA")
        val textPrimary = if (isDark) Color.parseColor("#F5F6FA") else Color.parseColor("#121318")
        val textSecondary = if (isDark) Color.parseColor("#9BA1B0") else Color.parseColor("#636875")
        val hairlineColor = if (isDark) Color.parseColor("#2A2D36") else Color.parseColor("#E5E7EB")
        val accentColor = Color.parseColor("#FA2D48")
        val density = act.resources.displayMetrics.density
        fun dp(v: Int): Int = (v * density + 0.5f).toInt()

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        if (clearExisting) {
            clearCookiesForUrls(cookieManager, cookieUrls)
        }

        val dialog = Dialog(act, android.R.style.Theme_DeviceDefault_NoActionBar)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.setCancelable(true)
        dialog.setCanceledOnTouchOutside(false)
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(bgSurface))
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
            statusBarColor = barSurface
            navigationBarColor = bgSurface
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isDark) {
                @Suppress("DEPRECATION")
                decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            }
        }

        val root = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(bgSurface)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        // Top toolbar
        val toolbar = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(barSurface)
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        }

        val closeBtn = TextView(act).apply {
            text = "關閉"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(textSecondary)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(if (isDark) Color.parseColor("#252832") else Color.parseColor("#EAECEF"))
            }
        }

        val titleCol = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(8), 0, dp(8), 0)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val titleView = TextView(act).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(null, Typeface.BOLD)
            setTextColor(textPrimary)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
        }
        val hostSubView = TextView(act).apply {
            text = "安全直連 · ${Uri.parse(targetUrl).host ?: ""}"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            setTextColor(textSecondary)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            gravity = Gravity.CENTER
        }
        titleCol.addView(titleView)
        titleCol.addView(hostSubView)

        val checkBtn = TextView(act).apply {
            text = "檢測登入"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                cornerRadius = dp(16).toFloat()
                setColor(accentColor)
            }
        }

        toolbar.addView(closeBtn)
        toolbar.addView(titleCol)
        toolbar.addView(checkBtn)

        val progressBar = ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 12
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2))
        }

        val divider = View(act).apply {
            setBackgroundColor(hairlineColor)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
        }

        val webView = WebView(act).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
            setBackgroundColor(bgSurface)
        }
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            if (userAgent.isNotEmpty()) {
                userAgentString = userAgent
            } else {
                // Remove `; wv)` token so official login portals render standard browser flows
                userAgentString = userAgentString.replace("; wv)", ")")
            }
        }

        fun harvestCookies(currentUrl: String?): LinkedHashMap<String, String> {
            try {
                cookieManager.flush()
            } catch (_: Exception) {
            }
            val merged = LinkedHashMap<String, String>()
            val probeUrls = LinkedHashSet<String>()
            probeUrls.addAll(cookieUrls)
            if (!currentUrl.isNullOrBlank() && isAllowedAuthUrl(currentUrl)) {
                probeUrls.add(currentUrl)
            }
            for (u in probeUrls) {
                val raw = try {
                    cookieManager.getCookie(u)
                } catch (_: Exception) {
                    null
                } ?: continue
                for (seg in raw.split(";")) {
                    val trimmed = seg.trim()
                    val eq = trimmed.indexOf('=')
                    if (eq <= 0) continue
                    val name = trimmed.substring(0, eq).trim()
                    val value = trimmed.substring(eq + 1).trim()
                    if (name.isEmpty()) continue
                    if (value.lowercase() in INVALID_COOKIE_VALUES) continue
                    merged[name] = value
                }
            }
            return merged
        }

        fun matchesRequired(cookies: Map<String, String>): Boolean {
            return requiredGroups.any { group ->
                group.all { requiredName ->
                    val hit = cookies[requiredName]
                        ?: cookies.entries.firstOrNull { it.key.equals(requiredName, ignoreCase = true) }?.value
                    !hit.isNullOrBlank() && hit.lowercase() !in INVALID_COOKIE_VALUES
                }
            }
        }

        fun completeWithCookies(finalCookies: Map<String, String>, finalUrl: String) {
            if (!finished.compareAndSet(false, true)) return
            val cookieHeader = finalCookies.entries.joinToString("; ") { "${it.key}=${it.value}" }
            val cookiesObj = JSObject()
            for ((k, v) in finalCookies) {
                cookiesObj.put(k, v)
            }
            cleanupDialogOnly()
            activeCall = null
            call.resolve(
                JSObject()
                    .put("ok", true)
                    .put("cancelled", false)
                    .put("cookie", cookieHeader)
                    .put("cookies", cookiesObj)
                    .put("finalUrl", finalUrl),
            )
        }

        fun checkCookiesAndMaybeFinish(manualTrigger: Boolean) {
            if (finished.get()) return
            val curUrl = webView.url ?: targetUrl
            val snap = harvestCookies(curUrl)
            if (matchesRequired(snap)) {
                if (manualTrigger) {
                    completeWithCookies(snap, curUrl)
                } else if (settleScheduled.compareAndSet(false, true)) {
                    mainHandler.postDelayed(
                        {
                            if (finished.get()) return@postDelayed
                            val latestUrl = activeWebView?.url ?: curUrl
                            val latestSnap = harvestCookies(latestUrl)
                            completeWithCookies(if (latestSnap.isNotEmpty()) latestSnap else snap, latestUrl)
                        },
                        SETTLE_DELAY_MS,
                    )
                }
            } else if (manualTrigger) {
                Toast.makeText(act, "暫未檢測到有效登入態，請先在頁面內完成登入", Toast.LENGTH_SHORT).show()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.progress = newProgress
                progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                // Keep OAuth popups (WeChat / QQ / Douyin) inside this same WebView instead of dropping them
                val temp = WebView(act)
                temp.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView?, request: WebResourceRequest?): Boolean {
                        val nextUrl = request?.url?.toString().orEmpty()
                        if (nextUrl.startsWith("https://", ignoreCase = true) || nextUrl.startsWith("http://", ignoreCase = true)) {
                            webView.loadUrl(nextUrl)
                        }
                        try {
                            temp.destroy()
                        } catch (_: Exception) {
                        }
                        return true
                    }
                }
                val transport = resultMsg?.obj as? WebView.WebViewTransport
                transport?.webView = temp
                resultMsg?.sendToTarget()
                return true
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val u = request?.url?.toString().orEmpty()
                if (u.startsWith("https://", ignoreCase = true) || u.startsWith("http://", ignoreCase = true)) {
                    val host = request?.url?.host.orEmpty()
                    if (host.isNotEmpty()) {
                        hostSubView.text = "安全直連 · $host"
                    }
                    return false
                }
                // Block custom app-jump schemes (snssdk://, orpheus://, qqmusic://) so web login stays in-modal
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val host = try {
                    Uri.parse(url.orEmpty()).host.orEmpty()
                } catch (_: Exception) {
                    ""
                }
                if (host.isNotEmpty()) {
                    hostSubView.text = "安全直連 · $host"
                }
                checkCookiesAndMaybeFinish(manualTrigger = false)
            }
        }

        closeBtn.setOnClickListener {
            if (finished.compareAndSet(false, true)) {
                cleanupDialogOnly()
                activeCall = null
                call.resolve(
                    JSObject()
                        .put("ok", false)
                        .put("cancelled", true)
                        .put("cookie", "")
                        .put("cookies", JSObject()),
                )
            }
        }

        checkBtn.setOnClickListener {
            checkCookiesAndMaybeFinish(manualTrigger = true)
        }

        dialog.setOnCancelListener {
            if (finished.compareAndSet(false, true)) {
                cleanupDialogOnly()
                activeCall = null
                call.resolve(
                    JSObject()
                        .put("ok", false)
                        .put("cancelled", true)
                        .put("cookie", "")
                        .put("cookies", JSObject()),
                )
            }
        }

        dialog.setOnKeyListener { _, keyCode, event ->
            if (keyCode == android.view.KeyEvent.KEYCODE_BACK &&
                event.action == android.view.KeyEvent.ACTION_UP &&
                webView.canGoBack()
            ) {
                webView.goBack()
                true
            } else {
                false
            }
        }

        root.addView(toolbar)
        root.addView(progressBar)
        root.addView(divider)
        root.addView(webView)
        dialog.setContentView(root)

        activeDialog = dialog
        activeWebView = webView

        val pollRunnable = object : Runnable {
            override fun run() {
                if (finished.get()) return
                checkCookiesAndMaybeFinish(manualTrigger = false)
                if (!finished.get()) {
                    mainHandler.postDelayed(this, POLL_INTERVAL_MS)
                }
            }
        }
        activePollRunnable = pollRunnable
        mainHandler.postDelayed(pollRunnable, POLL_INTERVAL_MS)

        val timeoutRunnable = Runnable {
            if (finished.compareAndSet(false, true)) {
                cleanupDialogOnly()
                activeCall = null
                call.resolve(
                    JSObject()
                        .put("ok", false)
                        .put("cancelled", false)
                        .put("cookie", "")
                        .put("cookies", JSObject())
                        .put("error", "網頁授權登入超時，請重新開啟嘗試"),
                )
            }
        }
        activeTimeoutRunnable = timeoutRunnable
        mainHandler.postDelayed(timeoutRunnable, timeoutMs)

        dialog.show()
        webView.loadUrl(targetUrl)
    }

    private fun clearCookiesForUrls(cookieManager: CookieManager, urls: List<String>) {
        try {
            for (u in urls) {
                val existing = cookieManager.getCookie(u) ?: continue
                val host = Uri.parse(u).host ?: continue
                for (seg in existing.split(";")) {
                    val eq = seg.indexOf('=')
                    if (eq <= 0) continue
                    val name = seg.substring(0, eq).trim()
                    if (name.isEmpty()) continue
                    cookieManager.setCookie(u, "$name=; Max-Age=0; Path=/")
                    val parts = host.split(".")
                    if (parts.size >= 2) {
                        val rootDomain = ".${parts.takeLast(2).joinToString(".")}"
                        cookieManager.setCookie(u, "$name=; Domain=$rootDomain; Max-Age=0; Path=/")
                    }
                }
            }
            cookieManager.flush()
        } catch (_: Exception) {
        }
    }

    private fun cleanupDialogOnly() {
        activePollRunnable?.let { mainHandler.removeCallbacks(it) }
        activeTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        activePollRunnable = null
        activeTimeoutRunnable = null
        val wv = activeWebView
        activeWebView = null
        val dlg = activeDialog
        activeDialog = null
        try {
            wv?.stopLoading()
            wv?.loadUrl("about:blank")
            (wv?.parent as? ViewGroup)?.removeView(wv)
            wv?.destroy()
        } catch (_: Exception) {
        }
        try {
            if (dlg != null && dlg.isShowing) {
                dlg.dismiss()
            }
        } catch (_: Exception) {
        }
    }

    private fun dismissActiveSession(cancelled: Boolean, error: String?) {
        val pending = activeCall
        activeCall = null
        cleanupDialogOnly()
        if (pending != null) {
            val res = JSObject()
                .put("ok", false)
                .put("cancelled", cancelled)
                .put("cookie", "")
                .put("cookies", JSObject())
            if (!error.isNullOrBlank()) res.put("error", error)
            pending.resolve(res)
        }
    }

    override fun handleOnDestroy() {
        mainHandler.post {
            dismissActiveSession(cancelled = true, error = null)
        }
        super.handleOnDestroy()
    }
}
