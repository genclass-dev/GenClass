package dev.genclass.harbor

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import dev.genclass.GenClass
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val clinic = Clinic()
        val how = intent.getStringExtra("end")
        if (how == "early") clinic.end(how)
        else if (how != null) Handler(Looper.getMainLooper()).postDelayed({ clinic.end(how) }, 1500)
        setContent { MaterialTheme { Surface(Modifier.fillMaxSize()) { Harbor(clinic) } } }
    }
}

@Composable
fun Harbor(clinic: Clinic) {
    var open by remember { mutableStateOf<Booking?>(null) }
    Column(Modifier.safeDrawingPadding().padding(16.dp)) {
        when (val b = open) {
            null -> Bookings(clinic) { open = it }
            else -> {
                BackHandler { open = null }
                InsuranceCard(clinic, b)
            }
        }
    }
}

@Composable
fun Bookings(clinic: Clinic, open: (Booking) -> Unit) {
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { GenClass.screen("Bookings") }
    Text("Harbor", style = MaterialTheme.typography.headlineLarge)
    for (b in clinic.bookings) TextButton({ open(b) }, Modifier.fillMaxWidth()) { Text("${b.name}, ${b.time}") }
    Button({ scope.launch { clinic.confirm(clinic.bookings[0]) } }, Modifier.fillMaxWidth()) { Text("Confirm the first booking") }
    Button({ clinic.move(clinic.bookings[0]) }, Modifier.fillMaxWidth()) { Text("Move the first booking") }
    Button({ clinic.export() }, Modifier.fillMaxWidth()) { Text("Export the week") }
    Text(clinic.note)
}

@Composable
fun InsuranceCard(clinic: Clinic, booking: Booking) {
    LaunchedEffect(Unit) { GenClass.screen("Insurance card") }
    Text("Insurance card", style = MaterialTheme.typography.headlineLarge)
    Text("Booking, ${booking.name}")
    Button({ clinic.saveCard(booking) }, Modifier.fillMaxWidth()) { Text("Save the card") }
}
