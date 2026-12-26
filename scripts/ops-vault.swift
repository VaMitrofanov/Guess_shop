import Foundation
import CryptoKit
import Security

enum VaultFailure: Error { case unavailable, invalid, failedCheck }
let input = FileHandle.standardInput.readDataToEndOfFile()
let encrypt = CommandLine.arguments.dropFirst().first == "seal"
let header = Data("PGDMP".utf8)
if encrypt && (!input.starts(with: header) || input.count < 1_048_576) { throw VaultFailure.invalid }
let query: [String:Any] = [
    kSecClass as String:kSecClassGenericPassword,
    kSecAttrService as String:"RobloxBank.Backup.v1",
    kSecAttrAccount as String:"database"
]
var found: CFTypeRef?
let result = SecItemCopyMatching(query.merging([kSecReturnData as String:true]) { _, n in n } as CFDictionary, &found)
let key: SymmetricKey
if result == errSecSuccess, let data = found as? Data, data.count == 32 {
    key = SymmetricKey(data: data)
} else if result == errSecItemNotFound && encrypt && CommandLine.arguments.contains("--init") {
    key = SymmetricKey(size: .bits256)
    let add = query.merging([kSecValueData as String:key.withUnsafeBytes { Data($0) },
                             kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { _, n in n }
    guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { throw VaultFailure.unavailable }
} else { throw VaultFailure.unavailable }
if encrypt {
    let sealed = try AES.GCM.seal(input, using: key)
    guard let data = sealed.combined, try AES.GCM.open(sealed, using: key) == input else { throw VaultFailure.failedCheck }
    FileHandle.standardOutput.write(data)
} else if CommandLine.arguments.dropFirst().first == "open" {
    let data = try AES.GCM.open(AES.GCM.SealedBox(combined: input), using: key)
    guard data.starts(with: header), isatty(STDOUT_FILENO) == 0 else { throw VaultFailure.invalid }
    FileHandle.standardOutput.write(data)
} else { throw VaultFailure.invalid }
