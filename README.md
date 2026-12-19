# AOD Network Tracker

Lightweight PWA network monitoring tool optimized for Netlify.

## Quick Deploy

```bash
# Install Netlify CLI
npm i -g netlify-cli

# Deploy
netlify deploy --prod
```

## Before Deploy

Generate icons in `/icons/`:
```bash
cd icons
# Use ImageMagick or download from realfavicongenerator.net
convert -size 192x192 xc:'#0d0d0f' -fill 'gradient:#0A84FF-#30D158' -draw "circle 96,96 96,48" icon-192.png
convert -size 512x512 xc:'#0d0d0f' -fill 'gradient:#0A84FF-#30D158' -draw "circle 256,256 256,128" icon-512.png
```

## Features

- **Real-time monitoring** - Latency, packet loss, speed tests
- **Offline-first** - Service Worker caching
- **Bot protection** - Ghost mode for crawlers
- **iPadOS UI** - Dark glass morphism design

## Files

```
/
├── index.html           # Main app (8KB)
├── service-worker.js    # PWA caching (1KB)
├── manifest.json        # PWA manifest
├── netlify.toml         # Netlify config
├── _headers             # Security headers
├── robots.txt           # Bot blocking
└── icons/               # PWA icons
```

## Size

- Total: ~15KB (gzipped)
- First load: <50KB

---

**No build required** - deploys instantly
