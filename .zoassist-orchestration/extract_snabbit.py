import zipfile
import io
import re

with zipfile.ZipFile("reference-apk/Snabbit_+House+Help+in+10+min_5.4.2_APKPure.xapk") as xapk:
    arm_bytes = xapk.read("config.arm64_v8a.apk")
    with zipfile.ZipFile(io.BytesIO(arm_bytes)) as arm_apk:
        libapp_bytes = arm_apk.read("lib/arm64-v8a/libapp.so")

print(f"libapp.so size: {len(libapp_bytes)} bytes")

# Extract URLs
raw_urls = re.findall(b'https?://[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,6}[^\\s"\'<>]*', libapp_bytes)
urls = set()
for u in raw_urls:
    try:
        urls.add(u.decode("utf-8"))
    except:
        pass

print(f"\n=== SNABBIT URLS ({len(urls)}) ===")
for u in sorted(urls)[:40]:
    print(f"  * {u}")

# Extract Dart class names / route names / Bloc states
classes = set(re.findall(b'[A-Z][a-zA-Z0-9]+(?:Screen|Page|View|Modal|Sheet|Bloc|Cubit|State|Event|Repository|Service|Controller)', libapp_bytes))
print(f"\n=== SNABBIT DART ARCHITECTURE IDENTIFIERS ({len(classes)}) ===")
decoded_classes = sorted([c.decode("latin1") for c in classes])
for c in decoded_classes[:60]:
    print(f"  * {c}")

# Search for booking / partner tracking keywords
keywords = ["partner", "booking", "checkout", "dispatch", "track", "society", "slot", "otp", "pass", "pack"]
print(f"\n=== KEY ARCHITECTURAL STRINGS ===")
for kw in keywords:
    matches = set(re.findall(f'{kw}[a-zA-Z0-9_]+'.encode('utf-8'), libapp_bytes, re.IGNORECASE))
    print(f"Keyword '{kw}' matches: {len(matches)}")
    sample = sorted([m.decode('latin1') for m in matches])[:10]
    print(f"  sample: {sample}")
