// The one secret the app keeps: its session on genclass.dev, in the iPhone's Keychain.
//
// Invariants:
// - One item (this app's service, one account name), readable only on this device after its first unlock
//   (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly): it is not in backups that move to another phone.
// - The token is never written anywhere else: not UserDefaults, not a file, not a log.

import Foundation
import Security

enum Keychain {
    private static let service = "dev.genclass.app.session"
    private static let account = "session"

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func read() -> Data? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    @discardableResult
    static func write(_ data: Data) -> Bool {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    static func clear() {
        SecItemDelete(query as CFDictionary)
    }
}
