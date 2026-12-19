package dev.gesturetv.receiver;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Scanner;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Client for Fire TV's built-in remote-control API (the one Amazon's Fire TV
 * mobile app uses), called on this TV at https://127.0.0.1:8080. Undocumented
 * by Amazon. Authorization is a per-client token from on-screen PIN pairing.
 *
 * TLS: the TV's certificate chains to an Amazon-internal root and isn't issued
 * to an IP address, so it is pinned instead: the leaf's SHA-256 fingerprint is
 * recorded at pairing and required on every later connection.
 */
final class NativeRemoteApi {
    private static final String BASE = "https://127.0.0.1:8080";
    private static final String WAKE = "http://127.0.0.1:8009/apps/FireTVRemote";
    private static final String API_KEY = "0987654321"; // fixed public constant of the protocol

    static final class Result {
        final int status;
        final JSONObject body;
        final String fingerprint;

        Result(int status, JSONObject body, String fingerprint) {
            this.status = status;
            this.body = body;
            this.fingerprint = fingerprint;
        }
    }

    private final String token;      // null while pairing
    private final String pinnedSha256; // null while pairing (trust on first use)

    NativeRemoteApi(String token, String pinnedSha256) {
        this.token = token;
        this.pinnedSha256 = pinnedSha256;
    }

    Result status() throws IOException { return request("GET", "/v1/FireTV/status", null); }

    Result action(String path) throws IOException { return request("POST", path, null); }

    Result displayPin() throws IOException {
        return request("POST", "/v1/FireTV/pin/display", "{\"friendlyName\":\"GestureTV receiver\"}");
    }

    Result verifyPin(String pin) throws IOException {
        return request("POST", "/v1/FireTV/pin/verify", "{\"pin\":\"" + pin.replaceAll("\\D", "") + "\"}");
    }

    /** DIAL call that (re)starts the TV's remote-control service. */
    static int wake() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(WAKE).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(1500);
            c.setReadTimeout(2000);
            c.setDoOutput(true);
            c.getOutputStream().close();
            int code = c.getResponseCode();
            c.disconnect();
            return code;
        } catch (IOException e) {
            return 0;
        }
    }

    private Result request(String method, String path, String body) throws IOException {
        final String[] seen = new String[1];
        HttpsURLConnection c = (HttpsURLConnection) new URL(BASE + path).openConnection();
        c.setSSLSocketFactory(socketFactory(seen));
        c.setHostnameVerifier((host, session) -> "127.0.0.1".equals(host)); // identity comes from the pin
        c.setRequestMethod(method);
        c.setConnectTimeout(1500);
        c.setReadTimeout(2500);
        c.setUseCaches(false);
        // Never reuse a connection: the TV's server hangs on reused keep-alive
        // connections, while a fresh connection per request stays reliable.
        c.setRequestProperty("Connection", "close");
        c.setRequestProperty("X-Api-Key", API_KEY);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        if (token != null) c.setRequestProperty("X-Client-Token", token);
        try {
            if ("POST".equals(method)) {
                c.setDoOutput(true);
                try (OutputStream o = c.getOutputStream()) {
                    if (body != null) o.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = c.getResponseCode();
            InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
            String text = "";
            if (in != null) {
                try (Scanner s = new Scanner(in, "UTF-8").useDelimiter("\\A")) {
                    text = s.hasNext() ? s.next() : "";
                }
            }
            JSONObject json;
            try {
                json = new JSONObject(text);
            } catch (Exception e) {
                json = new JSONObject();
            }
            return new Result(status, json, seen[0]);
        } finally {
            c.disconnect();
        }
    }

    private SSLSocketFactory socketFactory(final String[] seen) throws IOException {
        TrustManager pin = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("client certificates not used");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException("no certificate");
                String fp = sha256(chain[0]);
                seen[0] = fp;
                if (pinnedSha256 != null && !pinnedSha256.equals(fp)) {
                    throw new CertificateException("TV certificate does not match the pairing pin");
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        try {
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, new TrustManager[]{pin}, null);
            return ctx.getSocketFactory();
        } catch (Exception e) {
            throw new IOException(e);
        }
    }

    private static String sha256(X509Certificate cert) throws CertificateException {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02X", b));
            return sb.toString();
        } catch (Exception e) {
            throw new CertificateException(e);
        }
    }
}
