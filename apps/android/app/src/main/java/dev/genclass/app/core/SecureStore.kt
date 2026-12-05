// The one secret the app keeps: its session on genclass.dev (the credentials' JSON), the Keychain's place on Android.
// The port of apps/ios/GenClass/Core/Keychain.swift.
//
// Invariants:
// - The text is encrypted with an AES-256/GCM key that lives in the Android Keystore (alias "genclass.session", no user
//   authentication, never leaves the Keystore); only the ciphertext and its IV are on disk, in a private
//   SharedPreferences file. Nothing of it is backed up or moved to another phone (the manifest's allowBackup="false"
//   and data_extraction_rules.xml), and the key could not decrypt it there anyway.
// - The token is never written anywhere else: not another preference, not a file, not a log.
// - Nothing here throws: a Keystore that fails reads as nothing stored (signed out) and a write that fails says false.
// - `SecureStore` is an interface so tests and previews can keep the text in memory (`MemorySecureStore`).

package dev.genclass.app.core

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where the session's credentials are kept between launches. */
interface SecureStore {
    /** The text written last, or null when there is none or it cannot be read. */
    fun read(): String?

    /** Replaces what is kept with `text`. False when it could not be kept. */
    fun write(text: String): Boolean

    /** Forgets what is kept. */
    fun clear()
}

/** A store in memory only, for tests and previews: nothing outlives the process. */
class MemorySecureStore(private var text: String? = null) : SecureStore {
    override fun read(): String? = text

    override fun write(text: String): Boolean {
        this.text = text
        return true
    }

    override fun clear() {
        text = null
    }
}

/** The phone's store: the text encrypted with a key in the Android Keystore. */
class KeystoreSecureStore(context: Context) : SecureStore {
    private val prefs = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    private companion object {
        const val ALIAS = "genclass.session"
        const val FILE = "genclass.session"
        const val KEYSTORE = "AndroidKeyStore"
        const val CIPHER = "AES/GCM/NoPadding"
        const val TAG_BITS = 128
    }

    private fun key(create: Boolean): SecretKey? {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        if (!create) return null
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .build(),
        )
        return gen.generateKey()
    }

    override fun read(): String? = try {
        val ct = prefs.getString("ct", null)
        val iv = prefs.getString("iv", null)
        val k = if (ct == null || iv == null) null else key(create = false)
        if (ct == null || iv == null || k == null) {
            null
        } else {
            val c = Cipher.getInstance(CIPHER)
            c.init(Cipher.DECRYPT_MODE, k, GCMParameterSpec(TAG_BITS, Base64.decode(iv, Base64.NO_WRAP)))
            String(c.doFinal(Base64.decode(ct, Base64.NO_WRAP)), Charsets.UTF_8)
        }
    } catch (e: Exception) {
        null
    }

    override fun write(text: String): Boolean = try {
        val k = key(create = true)
        if (k == null) {
            false
        } else {
            val c = Cipher.getInstance(CIPHER)
            c.init(Cipher.ENCRYPT_MODE, k)
            val ct = c.doFinal(text.toByteArray(Charsets.UTF_8))
            prefs.edit()
                .putString("ct", Base64.encodeToString(ct, Base64.NO_WRAP))
                .putString("iv", Base64.encodeToString(c.iv, Base64.NO_WRAP))
                .commit()
        }
    } catch (e: Exception) {
        false
    }

    override fun clear() {
        try {
            prefs.edit().clear().commit()
        } catch (e: Exception) {
            // nothing more to do: an unreadable file is no session
        }
        try {
            KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(ALIAS)
        } catch (e: Exception) {
            // the key alone decrypts nothing
        }
    }
}
