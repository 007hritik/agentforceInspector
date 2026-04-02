FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    DISPLAY=:99 \
    VNC_PORT=5900 \
    NOVNC_PORT=6080 \
    SCREEN_WIDTH=1920 \
    SCREEN_HEIGHT=1080 \
    SCREEN_DEPTH=24

# Install Chromium (works on both amd64 and arm64), VNC, noVNC, and dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget ca-certificates unzip \
    xvfb x11vnc fluxbox \
    python3 python3-numpy \
    fonts-liberation fonts-noto-color-emoji \
    chromium chromium-common \
    xclip xsel dbus-x11 \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# Install noVNC for browser-based VNC access
RUN wget -q https://github.com/novnc/noVNC/archive/refs/tags/v1.4.0.tar.gz -O /tmp/novnc.tar.gz \
    && tar -xzf /tmp/novnc.tar.gz -C /opt \
    && mv /opt/noVNC-1.4.0 /opt/novnc \
    && ln -s /opt/novnc/vnc.html /opt/novnc/index.html \
    && wget -q https://github.com/novnc/websockify/archive/refs/tags/v0.11.0.tar.gz -O /tmp/websockify.tar.gz \
    && tar -xzf /tmp/websockify.tar.gz -C /opt/novnc/utils \
    && mv /opt/novnc/utils/websockify-0.11.0 /opt/novnc/utils/websockify \
    && rm -f /tmp/novnc.tar.gz /tmp/websockify.tar.gz

# Copy the extension into the container
COPY --chown=root:root . /ext/agentforce-xray
# Remove non-extension files from the copy
RUN rm -rf /ext/agentforce-xray/Dockerfile /ext/agentforce-xray/sample-pics /ext/agentforce-xray/docker-compose.yml /ext/agentforce-xray/.dockerignore

# Startup script
COPY --chmod=755 <<'STARTUP' /start.sh
#!/bin/bash
set -e

# Start D-Bus to suppress Chromium dbus errors
mkdir -p /run/dbus
dbus-daemon --system --fork 2>/dev/null || true
eval $(dbus-launch --sh-syntax) 2>/dev/null || true

# Start virtual framebuffer
Xvfb $DISPLAY -screen 0 ${SCREEN_WIDTH}x${SCREEN_HEIGHT}x${SCREEN_DEPTH} -ac &
sleep 1

# Start window manager
fluxbox &
sleep 1

# Start VNC server with clipboard sharing enabled
if [ -n "$VNC_PASSWORD" ]; then
  x11vnc -display $DISPLAY -forever -shared -rfbport $VNC_PORT -passwd "$VNC_PASSWORD" \
    -xkb -noxrecord -noxfixes -noxdamage &
else
  x11vnc -display $DISPLAY -forever -shared -rfbport $VNC_PORT -nopw \
    -xkb -noxrecord -noxfixes -noxdamage &
fi
sleep 1

# Start noVNC (web-based VNC client)
/opt/novnc/utils/novnc_proxy --vnc localhost:$VNC_PORT --listen $NOVNC_PORT &

sleep 1

# Launch Chromium with the extension loaded
# Note: Chromium supports --load-extension for unpacked extensions
chromium \
  --no-sandbox \
  --disable-gpu \
  --disable-dev-shm-usage \
  --no-first-run \
  --no-default-browser-check \
  --disable-background-networking \
  --enable-features=ExtensionsOnChromeURLs \
  --load-extension=/ext/agentforce-xray \
  --window-size=${SCREEN_WIDTH},${SCREEN_HEIGHT} \
  "${START_URL:-about:blank}" &

echo ""
echo "============================================"
echo "  Agentforce AgentforceInspector - Chrome Test Environment"
echo "============================================"
echo ""
echo "  Browser VNC:  http://localhost:${NOVNC_PORT}"
echo "  VNC client:   localhost:${VNC_PORT}"
echo ""
echo "  Chromium is running with the extension loaded."
echo "  Open a Salesforce org in the browser to test."
echo "============================================"
echo ""

# Keep container alive
wait
STARTUP

EXPOSE 5900 6080

CMD ["/start.sh"]
