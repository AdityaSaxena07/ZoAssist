import zipfile
import re

apk_path = "reference-apk/extracted/pronto/com.company.pronto.apk"
with zipfile.ZipFile(apk_path, "r") as z:
    bundle = z.read("assets/index.android.bundle").decode("utf-8", errors="ignore")

# Find screens, navigation names
screens = set(re.findall(r'name\s*:\s*["\']([A-Za-z0-9_]+(?:Screen|View|Modal|Page|BottomSheet|Tab|Stack))["\']', bundle))
nav_routes = set(re.findall(r'navigate\(["\']([A-Za-z0-9_]+)["\']', bundle))

# Find API URLs and paths
urls = set(re.findall(r'["\'](https?://[a-zA-Z0-9\.-]+(?:\.com|\.in|\.co|\.org|\.io)[^\s"\'<>]*)["\']', bundle))
api_endpoints = set(re.findall(r'["\'](/(?:api|v[0-9]|auth|booking|service|order|payment|user|partner|cart|address|catalog|slot)[a-zA-Z0-9_\.-]*)["\']', bundle))

print(f"=== PRONTO SCREENS ({len(screens)}) ===")
for s in sorted(screens)[:40]:
    print(f"  {s}")

print(f"\n=== PRONTO NAV ROUTES ({len(nav_routes)}) ===")
for r in sorted(nav_routes)[:40]:
    print(f"  {r}")

print(f"\n=== PRONTO HOSTS / URLS ({len(urls)}) ===")
for u in sorted(urls)[:30]:
    print(f"  {u}")

print(f"\n=== PRONTO API ENDPOINTS ({len(api_endpoints)}) ===")
for ep in sorted(api_endpoints)[:50]:
    print(f"  {ep}")
