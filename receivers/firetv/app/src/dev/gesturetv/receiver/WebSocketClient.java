package dev.gesturetv.receiver;

import android.util.Base64;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Collections;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Minimal RFC 6455 WebSocket client over TLS (Android 7 has no built-in one).
 * Text frames only; answers pings; verifies the server hostname.
 */
final class WebSocketClient implements Closeable {
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SSLSocket socket;
    private final DataInputStream in;
    private final OutputStream out;
    private volatile int closeCode = -1;

    private WebSocketClient(SSLSocket socket, InputStream in) throws IOException {
        this.socket = socket;
        this.in = new DataInputStream(in);
        this.out = socket.getOutputStream();
    }

    static WebSocketClient connect(URI uri) throws IOException {
        if (!"wss".equals(uri.getScheme())) throw new IOException("wss only");
        String host = uri.getHost();
        int port = uri.getPort() == -1 ? 443 : uri.getPort();
        SSLSocket s = (SSLSocket) SSLSocketFactory.getDefault().createSocket(host, port);
        SSLParameters params = s.getSSLParameters();
        params.setServerNames(Collections.singletonList(new SNIHostName(host)));
        s.setSSLParameters(params);
        s.setTcpNoDelay(true);
        s.setSoTimeout(15_000);
        s.startHandshake();
        if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(host, s.getSession())) {
            s.close();
            throw new IOException("hostname mismatch");
        }

        byte[] keyBytes = new byte[16];
        RANDOM.nextBytes(keyBytes);
        String key = Base64.encodeToString(keyBytes, Base64.NO_WRAP);
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        String request = "GET " + path + " HTTP/1.1\r\n"
                + "Host: " + host + (port == 443 ? "" : ":" + port) + "\r\n"
                + "Upgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n"
                + "User-Agent: GestureTV-FireTV-Receiver/0.1\r\n\r\n";
        s.getOutputStream().write(request.getBytes(StandardCharsets.UTF_8));
        s.getOutputStream().flush();

        InputStream raw = new BufferedInputStream(s.getInputStream());
        String headers = readHeaders(raw);
        if (!headers.startsWith("HTTP/1.1 101")) {
            s.close();
            throw new IOException("handshake refused: " + headers.split("\r\n")[0]);
        }
        String expected;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.UTF_8));
            expected = Base64.encodeToString(digest, Base64.NO_WRAP);
        } catch (Exception e) {
            throw new IOException(e);
        }
        if (!headers.toLowerCase().contains("sec-websocket-accept: " + expected.toLowerCase())) {
            s.close();
            throw new IOException("bad accept key");
        }
        s.setSoTimeout(0); // the caller's keep-alive pings detect dead links
        return new WebSocketClient(s, raw);
    }

    private static String readHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int matched = 0;
        while (matched < 4) {
            int b = in.read();
            if (b == -1) throw new EOFException("closed during handshake");
            buf.write(b);
            matched = (b == '\r' && (matched == 0 || matched == 2)) || (b == '\n' && (matched == 1 || matched == 3)) ? matched + 1 : 0;
            if (buf.size() > 16_384) throw new IOException("headers too large");
        }
        return buf.toString("UTF-8");
    }

    synchronized void sendText(String text) throws IOException {
        sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
    }

    private synchronized void sendFrame(int opcode, byte[] payload) throws IOException {
        ByteArrayOutputStream f = new ByteArrayOutputStream(payload.length + 14);
        f.write(0x80 | opcode);
        if (payload.length < 126) {
            f.write(0x80 | payload.length);
        } else if (payload.length < 65_536) {
            f.write(0x80 | 126);
            f.write(payload.length >> 8);
            f.write(payload.length & 0xff);
        } else {
            throw new IOException("frame too large");
        }
        byte[] mask = new byte[4];
        RANDOM.nextBytes(mask);
        f.write(mask, 0, 4);
        for (int i = 0; i < payload.length; i++) f.write(payload[i] ^ mask[i & 3]);
        out.write(f.toByteArray());
        out.flush();
    }

    /** Blocks for the next text message; returns null when the server closes. */
    String readText() throws IOException {
        while (true) {
            int b0 = in.readUnsignedByte();
            int b1 = in.readUnsignedByte();
            int opcode = b0 & 0x0f;
            long len = b1 & 0x7f;
            if (len == 126) len = in.readUnsignedShort();
            else if (len == 127) len = in.readLong();
            if (len > 65_536) throw new IOException("frame too large");
            byte[] mask = null;
            if ((b1 & 0x80) != 0) {
                mask = new byte[4];
                in.readFully(mask);
            }
            byte[] payload = new byte[(int) len];
            in.readFully(payload);
            if (mask != null) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
            switch (opcode) {
                case 0x1:
                    return new String(payload, StandardCharsets.UTF_8);
                case 0x8:
                    if (payload.length >= 2) closeCode = ((payload[0] & 0xff) << 8) | (payload[1] & 0xff);
                    try { sendFrame(0x8, new byte[0]); } catch (IOException ignored) {}
                    return null;
                case 0x9:
                    sendFrame(0xA, payload);
                    break;
                default:
                    break; // pong, binary, continuation: ignored
            }
        }
    }

    /** The close code the server sent, or -1. */
    int closeCode() {
        return closeCode;
    }

    @Override
    public void close() {
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }
}
