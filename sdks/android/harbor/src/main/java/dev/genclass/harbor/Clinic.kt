package dev.genclass.harbor

import android.system.Os
import android.system.OsConstants
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.genclass.GenClass
import dev.genclass.GenClassRequests
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.URL
import java.time.LocalDate
import java.util.UUID

class Booking(val id: Int, val name: String, val time: String, val photo: ByteArray? = null)

class NoSlot(message: String) : Exception(message)

class Clinic {
    val bookings = listOf(Booking(1, "Check-up", "09:30"), Booking(2, "Vaccination", "11:00"), Booking(3, "Follow-up", "14:15"))
    var note by mutableStateOf("")
    private val http = OkHttpClient.Builder().addInterceptor(GenClassRequests()).build()

    /** The bug: a card without a photo has none to read. */
    fun saveCard(b: Booking) {
        val photo = b.photo!!
        note = "Saved ${photo.size} bytes"
    }

    suspend fun confirm(b: Booking) {
        val request = Request.Builder().url("http://127.0.0.1:8798/harbor/bookings/${4100 + b.id}/confirm").post("".toRequestBody()).build()
        val status = withContext(Dispatchers.IO) { runCatching { http.newCall(request).execute().use { it.code } }.getOrDefault(0) }
        note = if (status == 200) "Confirmed" else "Not confirmed"
    }

    /** The other bug: work that belongs in the background. */
    fun export(seconds: Double = 3.5) {
        val until = System.nanoTime() + (seconds * 1e9).toLong()
        var n = 0L
        while (System.nanoTime() < until) n++
        note = "Exported"
    }

    /** An error the app catches, and reports. */
    fun move(b: Booking) {
        try {
            if (b.time < "12:00") throw NoSlot("no slot after ${b.time}")
        } catch (e: NoSlot) {
            GenClass.report(e)
            note = "No slot"
        }
    }

    // ---- for sdks/android/test/e2e.mjs: ways to end that no button has

    fun end(how: String) {
        when (how) {
            "null" -> saveCard(bookings[0])
            "own" -> throw NoSlot("no slot today")
            "index" -> bookings[bookings.size + 1].name
            "state" -> error("the clinic is closed")
            "overflow" -> note = "${again(1)}"
            "thread" -> Thread { saveCard(bookings[0]) }.start()
            "native" -> Os.kill(Os.getpid(), OsConstants.SIGSEGV)
            "freeze" -> export(120.0)
            "early" -> throw IllegalStateException("crashed while it opened")
            "typed" -> typed()
        }
    }

    /** What a person typed, in the words of the system's own exceptions. None of it may leave the phone. */
    private fun typed() {
        val name = "Mara Lindqvist"
        for (work in listOf<() -> Any?>(
            { name.toInt() },
            { "$name 12".toDouble() },
            { JSONObject("{\"patient\": \"$name\" oops}") },
            { JSONObject("<p>$name</p>") },
            { JSONObject().put("patient", name).getInt("patient") },
            { URL("$name://x") },
            { LocalDate.parse(name) },
            { UUID.fromString(name) },
            { Request.Builder().url("$name.example/a b") },
        )) runCatching { work() }.exceptionOrNull()?.let { GenClass.report(it) }
        GenClass.log("the note was saved")
        Thread { runCatching { http.newCall(Request.Builder().url("http://127.0.0.1:8798/harbor/search?q=Mara+Lindqvist").build()).execute().close() } }.start()
    }

    private fun again(n: Int): Int = if (n == 0) 0 else again(n + 1) + 1
}
