package com.xhd2005.puretone.ui

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.TypedValue
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.EnumMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Lightweight zero-GMS full-screen Camera2 + zxing:core QR scanner for MIYIN Connect,
 * with flashlight toggle and Gallery QR image decoding.
 */
class QrScannerActivity : AppCompatActivity() {

    private lateinit var textureView: TextureView
    private lateinit var overlayView: ScannerOverlayView
    private lateinit var torchBtn: TextView

    private var cameraThread: HandlerThread? = null
    private var cameraHandler: Handler? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var previewBuilder: CaptureRequest.Builder? = null
    private var torchEnabled = false
    private val finished = AtomicBoolean(false)
    private var lastDecodeMs = 0L

    private val qrReader = MultiFormatReader().apply {
        val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java)
        hints[DecodeHintType.POSSIBLE_FORMATS] = listOf(BarcodeFormat.QR_CODE)
        hints[DecodeHintType.TRY_HARDER] = true
        setHints(hints)
    }

    private val pickGalleryLauncher =
        registerForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
            if (uri != null) {
                decodeQrFromGalleryUri(uri)
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        textureView = TextureView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        root.addView(textureView)

        overlayView = ScannerOverlayView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
        }
        root.addView(overlayView)

        val dp = { v: Int ->
            TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()
        }

        // Top Bar: Back + Title + Torch
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(48), dp(18), dp(12))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.TOP,
            )
        }

        val closeBtn = createGlassPill("關閉", dp) {
            setResult(Activity.RESULT_CANCELED)
            finish()
        }
        val titleView = TextView(this).apply {
            text = "掃描電腦二維碼"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            paint.isFakeBoldText = true
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        torchBtn = createGlassPill("手電筒", dp) { toggleTorch() }

        topBar.addView(closeBtn)
        topBar.addView(titleView)
        topBar.addView(torchBtn)
        root.addView(topBar)

        // Bottom hint + Gallery Picker
        val bottomBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(12), dp(24), dp(48))
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM,
            )
        }

        val hintText = TextView(this).apply {
            text = "對準迷音 PC 端的連線二維碼，自動完成安全配對"
            setTextColor(Color.argb(215, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(18))
        }
        val galleryBtn = createGlassPill("從相簿識別二維碼", dp, accent = true) {
            pickGalleryLauncher.launch("image/*")
        }

        bottomBox.addView(hintText)
        bottomBox.addView(galleryBtn)
        root.addView(bottomBox)

        setContentView(root)
    }

    private fun createGlassPill(
        label: String,
        dp: (Int) -> Int,
        accent: Boolean = false,
        onClick: () -> Unit,
    ): TextView {
        val bg = GradientDrawable().apply {
            cornerRadius = dp(999).toFloat()
            if (accent) {
                setColor(Color.argb(230, 52, 86, 190))
                setStroke(dp(1), Color.argb(110, 255, 255, 255))
            } else {
                setColor(Color.argb(128, 20, 22, 28))
                setStroke(dp(1), Color.argb(72, 255, 255, 255))
            }
        }
        return TextView(this).apply {
            text = label
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            paint.isFakeBoldText = true
            background = bg
            setPadding(dp(16), dp(9), dp(16), dp(9))
            setOnClickListener { onClick() }
        }
    }

    override fun onResume() {
        super.onResume()
        startCameraThread()
        if (textureView.isAvailable) {
            openCamera()
        } else {
            textureView.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                    openCamera()
                }
                override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = Unit
                override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean = true
                override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
            }
        }
    }

    override fun onPause() {
        closeCamera()
        stopCameraThread()
        super.onPause()
    }

    private fun startCameraThread() {
        if (cameraThread != null) return
        cameraThread = HandlerThread("melune-qr-camera").also { it.start() }
        cameraHandler = Handler(cameraThread!!.looper)
    }

    private fun stopCameraThread() {
        cameraThread?.quitSafely()
        try {
            cameraThread?.join(500)
        } catch (_: Exception) {}
        cameraThread = null
        cameraHandler = null
    }

    private fun openCamera() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            return
        }
        val manager = getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return
        try {
            val backId = manager.cameraIdList.firstOrNull { id ->
                manager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) ==
                    CameraCharacteristics.LENS_FACING_BACK
            } ?: manager.cameraIdList.firstOrNull() ?: return

            manager.openCamera(
                backId,
                object : CameraDevice.StateCallback() {
                    override fun onOpened(camera: CameraDevice) {
                        cameraDevice = camera
                        startPreviewSession(camera)
                    }
                    override fun onDisconnected(camera: CameraDevice) {
                        camera.close()
                        cameraDevice = null
                    }
                    override fun onError(camera: CameraDevice, error: Int) {
                        camera.close()
                        cameraDevice = null
                    }
                },
                cameraHandler,
            )
        } catch (_: Exception) {
            // Camera unavailable; user can still pick QR from Gallery
        }
    }

    private fun startPreviewSession(camera: CameraDevice) {
        try {
            val st = textureView.surfaceTexture ?: return
            st.setDefaultBufferSize(1280, 720)
            val previewSurface = Surface(st)

            val reader = ImageReader.newInstance(640, 480, ImageFormat.YUV_420_888, 2)
            reader.setOnImageAvailableListener({ r ->
                val img = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val now = System.currentTimeMillis()
                    if (!finished.get() && now - lastDecodeMs >= 120L) {
                        lastDecodeMs = now
                        val yPlane = img.planes[0]
                        val buf = yPlane.buffer
                        val data = ByteArray(buf.remaining())
                        buf.get(data)
                        val rowStride = yPlane.rowStride
                        val source = PlanarYUVLuminanceSource(
                            data,
                            rowStride,
                            img.height,
                            0,
                            0,
                            img.width.coerceAtMost(rowStride),
                            img.height,
                            false,
                        )
                        val bitmap = BinaryBitmap(HybridBinarizer(source))
                        try {
                            val result = qrReader.decodeWithState(bitmap)
                            val txt = result?.text?.trim().orEmpty()
                            if (txt.isNotEmpty()) {
                                deliverResult(txt)
                            }
                        } catch (_: Exception) {
                            // no QR in frame
                        } finally {
                            qrReader.reset()
                        }
                    }
                } finally {
                    img.close()
                }
            }, cameraHandler)
            imageReader = reader

            val builder = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                addTarget(previewSurface)
                addTarget(reader.surface)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                if (torchEnabled) {
                    set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH)
                }
            }
            previewBuilder = builder

            @Suppress("DEPRECATION")
            camera.createCaptureSession(
                listOf(previewSurface, reader.surface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        captureSession = session
                        try {
                            session.setRepeatingRequest(builder.build(), null, cameraHandler)
                        } catch (_: Exception) {}
                    }
                    override fun onConfigureFailed(session: CameraCaptureSession) = Unit
                },
                cameraHandler,
            )
        } catch (_: Exception) {}
    }

    private fun toggleTorch() {
        torchEnabled = !torchEnabled
        torchBtn.text = if (torchEnabled) "關手電" else "手電筒"
        val builder = previewBuilder ?: return
        val session = captureSession ?: return
        try {
            builder.set(
                CaptureRequest.FLASH_MODE,
                if (torchEnabled) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF,
            )
            session.setRepeatingRequest(builder.build(), null, cameraHandler)
        } catch (_: Exception) {}
    }

    private fun decodeQrFromGalleryUri(uri: Uri) {
        try {
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
            val maxDim = maxOf(opts.outWidth, opts.outHeight).coerceAtLeast(1)
            var sample = 1
            while (maxDim / sample > 1280) sample *= 2

            val decodeOpts = BitmapFactory.Options().apply {
                inSampleSize = sample
                inPreferredConfig = Bitmap.Config.ARGB_8888
            }
            val bmp = contentResolver.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, decodeOpts)
            } ?: run {
                Toast.makeText(this, "無法讀取所選圖片", Toast.LENGTH_SHORT).show()
                return
            }
            try {
                val pixels = IntArray(bmp.width * bmp.height)
                bmp.getPixels(pixels, 0, bmp.width, 0, 0, bmp.width, bmp.height)
                val source = RGBLuminanceSource(bmp.width, bmp.height, pixels)
                val binary = BinaryBitmap(HybridBinarizer(source))
                val res = qrReader.decodeWithState(binary)
                val txt = res?.text?.trim().orEmpty()
                if (txt.isNotEmpty()) {
                    deliverResult(txt)
                } else {
                    Toast.makeText(this, "圖片中未識別到二維碼", Toast.LENGTH_SHORT).show()
                }
            } catch (_: Exception) {
                Toast.makeText(this, "圖片中未識別到有效二維碼", Toast.LENGTH_SHORT).show()
            } finally {
                qrReader.reset()
                bmp.recycle()
            }
        } catch (_: Exception) {
            Toast.makeText(this, "識別相簿二維碼失敗", Toast.LENGTH_SHORT).show()
        }
    }

    private fun deliverResult(text: String) {
        if (!finished.compareAndSet(false, true)) return
        runOnUiThread {
            try {
                val vib = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib?.vibrate(VibrationEffect.createOneShot(32, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    vib?.vibrate(32)
                }
            } catch (_: Exception) {}
            setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_QR_TEXT, text))
            finish()
        }
    }

    private fun closeCamera() {
        try { captureSession?.close() } catch (_: Exception) {}
        captureSession = null
        try { cameraDevice?.close() } catch (_: Exception) {}
        cameraDevice = null
        try { imageReader?.close() } catch (_: Exception) {}
        imageReader = null
    }

    private class ScannerOverlayView(context: Context) : View(context) {
        private val scrimPaint = Paint().apply { color = Color.argb(148, 0, 0, 0) }
        private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
        }
        private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(235, 107, 150, 255)
            style = Paint.Style.STROKE
            strokeWidth = 6f
        }
        private val laserPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(220, 107, 150, 255)
            strokeWidth = 4f
        }
        private var laserPhase = 0f

        init {
            setLayerType(LAYER_TYPE_SOFTWARE, null)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val boxSize = (minOf(w, h) * 0.68f).coerceAtMost(760f)
            val left = (w - boxSize) / 2f
            val top = (h - boxSize) / 2f - 40f
            val rect = RectF(left, top, left + boxSize, top + boxSize)
            val r = 48f

            canvas.drawRect(0f, 0f, w, h, scrimPaint)
            canvas.drawRoundRect(rect, r, r, clearPaint)
            canvas.drawRoundRect(rect, r, r, borderPaint)

            laserPhase = (laserPhase + 0.018f) % 1f
            val y = top + r + (boxSize - r * 2f) * laserPhase
            canvas.drawLine(left + 26f, y, left + boxSize - 26f, y, laserPaint)
            postInvalidateDelayed(24L)
        }
    }

    companion object {
        const val EXTRA_QR_TEXT = "qr_text"
    }
}
