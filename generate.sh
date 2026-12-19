#!/bin/bash
# Generate PWA icons from icon.svg
cd icons

# Check for ImageMagick
if command -v convert &> /dev/null; then
    echo "Generating icons..."
    convert -size 192x192 xc:'#0d0d0f' -fill 'url(#gradient)' -draw "circle 96,96 96,48" icon-192.png 2>/dev/null || \
    convert -size 192x192 xc:'#0d0d0f' -fill 'gradient:#0A84FF-#30D158' -draw "circle 96,96 96,48" icon-192.png
    convert -size 512x512 xc:'#0d0d0f' -fill 'gradient:#0A84FF-#30D158' -draw "circle 256,256 256,128" icon-512.png
    echo "✓ Icons generated"
else
    echo "Install ImageMagick or use realfavicongenerator.net"
fi
