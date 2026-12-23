# How SacShark uses encryption

[中文摘要在文末](#中文摘要)

This document describes the cryptography in SacShark for Windows, macOS, iPhone, iPad and Android: which algorithms it uses, and the exact steps of the protocols that connect a phone to a computer. It is published so that anyone can read, check or reimplement them.

SacShark uses only published, standard algorithms. It does not define any cipher, hash, key exchange or signature of its own. Sections 2 to 4 describe how those algorithms are combined.

Anyone may implement what is described here. Questions and security reports: hi@sacshark.com

## 1. Algorithms

| Purpose | Algorithms | Standard |
|---|---|---|
| Internet connections (AI providers, downloads, sacshark.com) | TLS | RFC 8446, RFC 5246 |
| API keys stored on the device | AES-256-GCM | FIPS 197, SP 800-38D |
| Pairing with a 6-digit code | SPAKE2 on P-256, SHA-256, HKDF, HMAC | RFC 9382, RFC 5869, RFC 2104 |
| Phone to computer connection | HKDF-SHA256, AES-256-GCM | RFC 5869, SP 800-38D |
| Copying API keys to the phone app | ECDH on P-256, SHA-256, HKDF, AES-256-GCM | SP 800-56A, RFC 5869, SP 800-38D |
| Browser notifications (desktop) | Web Push encryption, VAPID | RFC 8291, RFC 8188, RFC 8292 |
| Checking update information (desktop) | Ed25519 | RFC 8032 |
| Checking ChatGPT sign-in tokens | JSON Web Signature | RFC 7515, RFC 7518 |
| Connecting to the srv.us relay (desktop) | SSH, using the ssh program on the computer | RFC 4251 to RFC 4254 |
| Reading PDF files that restrict copying | PDF standard security handler | ISO 32000 |

TLS and the basic algorithms come from OpenSSL or BoringSSL, the browser's Web Crypto, or the operating system. SacShark has its own implementations of SPAKE2, from RFC 9382, and of RC4, which older PDF files need.

**Stored API keys.** Each key is encrypted as `iv (12 bytes) | ciphertext | tag (16 bytes)` with a random 256-bit master key. The master key is protected by Windows DPAPI, the macOS or iOS Keychain, or a key held in the Android Keystore.

If that system protection isn't available, the apps keep newly entered API keys only in memory, and store them unencrypted only if the user chooses to. (Desktop versions before 0.5.0 stored them unencrypted in that case. Unencrypted keys left by those versions stay until they can be encrypted or the user removes them.)

## Notation

- `|` joins byte strings. Text is UTF-8. `b64u` is base64url without padding.
- `HKDF(key, salt, info, n)` is HKDF-SHA256 with `n` bytes of output. An empty salt is a zero-length salt.
- P-256 public keys are 65 bytes, uncompressed (`04 | x | y`). An ECDH result is the 32-byte x coordinate.
- `seal(key, aad, data)` is `iv | ciphertext | tag` from AES-256-GCM, with a new random 12-byte `iv` each time and a 16-byte tag.

## 2. Pairing a phone with a computer

The phone may reach the computer through a relay (a Cloudflare or srv.us tunnel). The relay ends the outer HTTPS connection, so SacShark adds its own layer. Pairing gives both sides a 32-byte link key `K` that the relay never sees.

**By QR code.** The computer creates 32 random bytes as `K` and shows a QR code whose URL ends in `#k=<b64u(K)>`. The part after `#` is never sent over the network. The phone proves that it scanned the code by sending `seal(up, "pair", JSON)`, where `up` is defined in section 3. The code works once and expires.

**By 6-digit code.** Both sides run SPAKE2 (RFC 9382) with P-256, SHA-256, HKDF and HMAC. The phone is party A with identity `phone`; the computer is party B with identity `computer`.

1. `w = HKDF(code, "", "sac1 code", 40)`, read as a big-endian integer, modulo the group order.
2. The shares `pA`, `pB`, the transcript `TT` and the confirmation keys follow RFC 9382, with no additional data. `Ke | Ka = SHA256(TT)`, 16 bytes each.
3. The computer sends its confirmation first. The phone checks it before sending its own.
4. `K = HKDF(Ke, "", "sac1 pair", 32)`.

The code itself is never sent. Each attempt tests one guess, and the code is replaced after five attempts.

## 3. Phone to computer connection

Two keys come from the link key: `up = HKDF(K, "", "sac1 up", 32)` for phone to computer, and `down = HKDF(K, "", "sac1 down", 32)` for computer to phone.

**Requests.** The phone picks a random 16-byte id `i` (as b64u) and sends it with `seal(up, "req " | i, length | head | body)`. `length` is the size of `head` as a 4-byte big-endian integer. `head` is JSON with the id, time, method, path and headers.

**Responses.** A response is a series of frames, each sent as a 4-byte big-endian length and `seal(down, "res " | i | " " | n, type | data)`. `n` counts from 0. Type 0 is the status and headers, 1 is data, and 2 marks the end. A missing, reordered or shortened frame fails to decrypt or lacks the end mark.

**WebSocket.** The phone opens with `seal(up, "ws", JSON)`, and the computer answers with `seal(down, "wsh " | i, JSON)` containing a random value `r`. Later messages use the additional data `"wsu " | i | r | " " | n` (phone to computer) and `"wsd " | i | r | " " | n` (computer to phone), each with its own counter from 0. The first byte of each later message, inside the encryption, is its type: 1 for text, 2 for binary.

**Files.** Files up to 200 MB sent between the computer and a paired phone through a relay get a second layer inside the connection above: `iv | ciphertext | tag` from AES-256-GCM, using `K` directly and no additional data. Larger uploads from the phone through a relay are refused. Larger downloads from the computer don't get the second layer, but are still encrypted by the connection.

**Replay.** The computer accepts a request only if its time is within two minutes and its id is new. Shortly after a restart, the request must also carry a random value from the current run.

## 4. Copying API keys to the phone app

This runs inside the connection from section 3 and adds a second, independent layer. The user confirms it by typing a code shown on the phone into the computer.

1. The phone creates a one-time P-256 key pair and a random 16-byte `nonce`. It sends only `commit = SHA256("sac-keys1 commit" | phonePub | nonce)`.
2. The computer creates its own one-time P-256 key pair and a random `id`, and returns `id` and `pcPub`.
3. The phone sends `phonePub` and `nonce`. The computer checks them against `commit` and stops if they differ.
4. Both sides compute:
   - `Z = ECDH(own private key, other public key)`
   - `T = SHA256("sac-keys1" | id | commit | pcPub | phonePub | nonce)`
   - `key = HKDF(Z, T, "sac-keys1 key", 32)`
   - `code = HKDF(Z, T, "sac-keys1 code", 4)`, read as a big-endian integer, modulo 1,000,000, shown as 6 digits
5. The phone shows `code`. The user types it on the computer and chooses which keys to copy. Three wrong codes, or three minutes, cancel the request.
6. The computer sends `seal(key, "sac-keys1 box " | id, JSON)` once. The one-time keys are then discarded.

Because the phone commits to its public key before it sees the computer's, someone in the middle cannot try many keys until the two codes match.

## 5. What this does not protect against

- Malware that already runs on your computer or phone as you.
- When a computer is opened from a **phone browser** through a relay, the first page and its scripts come through that relay. A dishonest relay could change them. The iPhone and Android apps use the scripts built into the app instead.
- Your AI provider sees what you send to it.

## 6. Test vectors

All values are hexadecimal unless noted. These keys are examples and are not used anywhere.

Section 2, pairing by code:

```
code       123456 (text)
x (phone)  00f19457f07ea5da74843f9538d50dd041c6e549933b36df1e6457a3572147ff
y (comp.)  00d772cce5e3be1cf186bc0b8da51a9e252cd6638d81d398fee37cc66bb71979
pA         04e3f0be5002f100f17f47c2ccb1a00a3628885ed6c2012c900c58b4cfe3dc3570240a30914b54f1b562657939a4e0e1605ce59e3235df2740be776c2f8ec62375
pB         046218ea4ad5ba21a1d3af022be21dc7d78b155e4f6d57cde56cf1bfd7b1829f3bb41f633682e430a325d283971a833f0a683c69e37fecd4050b305992a4cad98e
confirm A  86b5890a658d41315e64adfcf2bd5a1e45a8829db05738c30e96525163daab39
confirm B  29073491eb7ee0219f44d92050f9c4e7a6d46092e03fac8e889d932cc7921531
K          80c70095c41ed8ca18ef239461ab8725ac7b5066115dabf22c157a29d5154af8
```

Section 3, connection keys:

```
K          a508d4422e136270c6b877360cc277fb8dc4b23f5047d888bece45919cb96b9d
up         421aa7ab0053bb133f415abb4a9a4dd8af337d4659de317a52ef7730b2573fe3
down       9a3871f5831c3152ceb8864ecadcfa8e88b01293c573156ff7f86cf86bd72e36
```

Section 4, copying keys:

```
phonePriv  0e718f3daf50ba553c96ddbc2bee8dc18ace8fc0f959c8ba922c8fceb5ec3cb4
pcPriv     335b88338091601e330546cd6f00aac080fcc3a7cf5b0c6f1a98379187774cf0
id         8Lz9gavvzfmuXl3l (text)
nonce      0dacfa69fb6e61485f10ff0cc13af812
phonePub   04e2b469fcc0aca81fb76f8753af4eb668b3795e6e503338b4500930d7d7d4ba5bb03c3897e25471e02b080b1d316d71f1d2f6a017058390e233e1d7c758276467
pcPub      04783dd13146ce7fde4953ea578700daca6459abb48e8b4fd78329f03ab8008ea08220eff7c14a199df360cb678f50370ccb426e0b380f6f7be531d6e08285f26a
commit     96c7c0b94760f98f52966c42ecf50ace2cdbdc6a641a3bf0c38db29b06d83790
Z          78336358727ef20d4cf67a94649e6f3147ed36b21e477fe91d1970f5efe4c0a8
key        4ee698882162ca1b577a9fa46ea6ff39bbfcdce815b67c3ad3ff9eef8043e255
code       863673 (text)
```

## 中文摘要

SacShark 只使用公开的标准算法：TLS、AES-256-GCM、SHA-256、HKDF、P-256 上的 ECDH，以及 SPAKE2（RFC 9382）。没有自创的加密算法。

本文公开了手机和电脑配对、连接、复制 API Key 的完整步骤，并附有测试数据，任何人都可以查看、核对或自己实现。安全性来自每次生成的钥匙和核对码，不依赖对这些步骤保密。

有安全问题请联系 hi@sacshark.com 。
